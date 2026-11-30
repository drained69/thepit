// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title ThePit Duel: fog of war between two players who trust nobody
/// @notice Two players hide a throne and two armies each in the same 6x6 pit. Every turn both seal
///         encrypted orders; when the second order arrives the contract moves everyone at once,
///         resolves battles and throne captures, and computes what each player can see, all under FHE.
///         There is no game server and no referee: neither the opponent, nor the developer, nor a
///         block explorer can read the map. Optional sealed wagers in an ERC-7984 token go to the winner.
/// @dev Side 0 (creator) holds rows 3..5, side 1 (joiner) rows 0..2. A dead army sits at (DEAD, DEAD).
///      Rules match ThePit (solo): same moves, battles, decoys, throne captures and vision.
/// @author ThePit
contract ThePitDuel is ZamaEthereumConfig {
    /// @notice Side length of the square board.
    uint8 public constant SIZE = 6;
    /// @notice Highest row or column index.
    uint8 public constant MAX_ROW = SIZE - 1;
    /// @notice Row and column of a dead army, and the "unseen" value in views.
    uint8 public constant DEAD = 31;
    /// @notice Turn limit; reaching it with both thrones standing is a draw.
    uint8 public constant MAX_TURNS = 30;
    /// @notice Total strength each player splits between two armies (0 = a decoy).
    uint8 public constant STRENGTH_BUDGET = 12;
    /// @notice Largest wager accepted (larger encrypted wagers are clamped).
    uint64 public constant MAX_STAKE = 50;
    /// @notice A player who does not seal orders in time forfeits (or, if neither does, the duel is drawn).
    uint64 public constant TURN_TIMEOUT = 15 minutes;

    enum Status {
        Open, // waiting for an opponent
        Active,
        Over,
        Cancelled
    }

    enum Outcome {
        None,
        Side0Wins,
        Side1Wins,
        Draw
    }

    enum Reason {
        None,
        Throne, // proven by the KMS: a throne fell or an army line was wiped out
        TurnLimit,
        Forfeit // the other side missed the turn deadline
    }

    struct Army {
        euint8 r;
        euint8 c;
        euint8 s;
    }

    struct Side {
        address player;
        euint8 hqR;
        euint8 hqC;
        Army[2] armies;
        euint8[2] viewR; // opponent armies as seen by this side, DEAD = unseen
        euint8[2] viewC;
        ebool lost;
        bool committed;
        euint8[2] orders;
        bool staked;
        euint64 stake;
    }

    struct Duel {
        Side[2] sides;
        uint8 turn;
        Status status;
        Outcome outcome;
        Reason reason;
        uint64 deadline;
    }

    struct Record {
        uint32 wins;
        uint32 losses;
        uint32 draws;
    }

    /* solhint-disable immutable-vars-naming */
    /// @notice The confidential token used for wagers.
    /// @dev Lower-case on purpose: the public getter `embers()` is part of the ABI.
    IERC7984 public immutable embers;
    /* solhint-enable immutable-vars-naming */
    /// @notice Number of duels created; ids run from 1 to duelCount.
    uint256 public duelCount;
    mapping(uint256 duelId => Duel duel) private _duels;
    /// @notice The most recent duel each player created or joined.
    mapping(address player => uint256 duelId) public latestDuelOf;
    /// @notice Wins, losses and draws per player.
    mapping(address player => Record record) public recordOf;

    /// @notice A duel was opened.
    /// @param duelId the duel
    /// @param creator side 0
    event DuelCreated(uint256 indexed duelId, address indexed creator);
    /// @notice A rival joined; the duel is active.
    /// @param duelId the duel
    /// @param joiner side 1
    event DuelJoined(uint256 indexed duelId, address indexed joiner);
    /// @notice The creator called off an unjoined duel.
    /// @param duelId the duel
    event DuelCancelled(uint256 indexed duelId);
    /// @notice A side sealed its orders.
    /// @param duelId the duel
    /// @param side 0 or 1
    /// @param turn the turn being played
    event OrdersSealed(uint256 indexed duelId, uint8 side, uint8 turn);
    /// @notice Both orders were in; the turn was resolved.
    /// @param duelId the duel
    /// @param turn the new turn number
    event TurnResolved(uint256 indexed duelId, uint8 turn);
    /// @notice A side sealed a wager (the amount stays encrypted).
    /// @param duelId the duel
    /// @param side 0 or 1
    event Staked(uint256 indexed duelId, uint8 side);
    /// @notice The duel ended.
    /// @param duelId the duel
    /// @param outcome Side0Wins, Side1Wins or Draw
    /// @param reason Throne, TurnLimit or Forfeit
    /// @param turn the final turn
    event DuelOver(uint256 indexed duelId, Outcome outcome, Reason reason, uint8 turn);

    error NotInDuel();
    error WrongStatus();
    error AlreadyCommitted();
    error AlreadyStaked();
    error CannotJoinOwnDuel();
    error NotOver();
    error DeadlineNotPassed();
    error UseFinish();
    error TurnLimitReached();

    constructor(IERC7984 embers_) {
        embers = embers_;
    }

    // ---------------------------------------------------------------------------------------------
    // Lobby
    // ---------------------------------------------------------------------------------------------

    /// @notice Open a duel as side 0. Throne row is clamped to 3..5; strengths as in ThePit.
    /// @param hqRow encrypted throne row
    /// @param hqCol encrypted throne column
    /// @param s0 encrypted strength of army 0
    /// @param s1 encrypted strength of army 1
    /// @param proof input proof from the relayer SDK
    /// @return duelId the new duel
    function createDuel(
        externalEuint8 hqRow,
        externalEuint8 hqCol,
        externalEuint8 s0,
        externalEuint8 s1,
        bytes calldata proof
    ) external returns (uint256 duelId) {
        duelId = ++duelCount;
        Duel storage d = _duels[duelId];
        Side storage me = d.sides[0];
        me.player = msg.sender;
        latestDuelOf[msg.sender] = duelId;
        me.hqR = FHE.max(FHE.min(FHE.fromExternal(hqRow, proof), MAX_ROW), 3);
        me.hqC = FHE.min(FHE.fromExternal(hqCol, proof), MAX_ROW);
        _setupSide(me, FHE.fromExternal(s0, proof), FHE.fromExternal(s1, proof));
        emit DuelCreated(duelId, msg.sender);
    }

    /// @notice Join an open duel as side 1. Throne row is clamped to 0..2.
    /// @param duelId the open duel to join
    /// @param hqRow encrypted throne row
    /// @param hqCol encrypted throne column
    /// @param s0 encrypted strength of army 0
    /// @param s1 encrypted strength of army 1
    /// @param proof input proof from the relayer SDK
    function joinDuel(
        uint256 duelId,
        externalEuint8 hqRow,
        externalEuint8 hqCol,
        externalEuint8 s0,
        externalEuint8 s1,
        bytes calldata proof
    ) external {
        Duel storage d = _duels[duelId];
        if (d.status != Status.Open || d.sides[0].player == address(0)) revert WrongStatus();
        if (d.sides[0].player == msg.sender) revert CannotJoinOwnDuel();
        Side storage me = d.sides[1];
        me.player = msg.sender;
        latestDuelOf[msg.sender] = duelId;
        me.hqR = FHE.min(FHE.fromExternal(hqRow, proof), 2);
        me.hqC = FHE.min(FHE.fromExternal(hqCol, proof), MAX_ROW);
        _setupSide(me, FHE.fromExternal(s0, proof), FHE.fromExternal(s1, proof));
        d.status = Status.Active;
        d.deadline = uint64(block.timestamp) + TURN_TIMEOUT;
        emit DuelJoined(duelId, msg.sender);
    }

    /// @notice The creator can call off a duel nobody joined; any stake is returned.
    /// @param duelId your open duel
    function cancelDuel(uint256 duelId) external {
        Duel storage d = _duels[duelId];
        if (d.status != Status.Open) revert WrongStatus();
        if (d.sides[0].player != msg.sender) revert NotInDuel();
        d.status = Status.Cancelled;
        _refund(d.sides[0]);
        emit DuelCancelled(duelId);
    }

    /// @notice Stake an encrypted amount before your first orders. Your opponent never learns how much.
    ///         The winner takes both stakes; a draw refunds them. Needs `embers.setOperator(this, until)`.
    /// @param duelId your duel
    /// @param amount encrypted wager (clamped to MAX_STAKE)
    /// @param proof input proof from the relayer SDK
    function placeStake(uint256 duelId, externalEuint64 amount, bytes calldata proof) external {
        Duel storage d = _duels[duelId];
        uint8 i = _sideOf(d, msg.sender);
        Side storage me = d.sides[i];
        if (d.status == Status.Active) {
            if (d.turn != 0 || me.committed) revert WrongStatus();
        } else if (d.status != Status.Open) {
            revert WrongStatus();
        }
        if (me.staked) revert AlreadyStaked();
        euint64 wanted = FHE.min(FHE.fromExternal(amount, proof), MAX_STAKE);
        FHE.allowTransient(wanted, address(embers));
        euint64 taken = embers.confidentialTransferFrom(msg.sender, address(this), wanted);
        me.stake = taken;
        me.staked = true;
        FHE.allowThis(taken);
        FHE.allow(taken, msg.sender);
        emit Staked(duelId, i);
    }

    // ---------------------------------------------------------------------------------------------
    // Turns: sealed simultaneous orders
    // ---------------------------------------------------------------------------------------------

    /// @notice Seal your orders (0 hold, 1 north, 2 south, 3 west, 4 east). The second player to seal
    ///         triggers the resolution of the whole turn in the same transaction.
    /// @param duelId your duel
    /// @param order0 encrypted order for army A
    /// @param order1 encrypted order for army B
    /// @param proof input proof from the relayer SDK
    function commitOrders(uint256 duelId, externalEuint8 order0, externalEuint8 order1, bytes calldata proof) external {
        Duel storage d = _duels[duelId];
        if (d.status != Status.Active) revert WrongStatus();
        uint8 i = _sideOf(d, msg.sender);
        Side storage me = d.sides[i];
        if (me.committed) revert AlreadyCommitted();
        if (d.turn >= MAX_TURNS) revert TurnLimitReached();

        me.orders[0] = FHE.fromExternal(order0, proof);
        me.orders[1] = FHE.fromExternal(order1, proof);
        FHE.allowThis(me.orders[0]);
        FHE.allowThis(me.orders[1]);
        me.committed = true;
        emit OrdersSealed(duelId, i, d.turn);

        if (d.sides[1 - i].committed) _resolve(duelId, d);
    }

    /// @notice After the turn deadline: if only one side sealed orders, that side wins by forfeit;
    ///         if neither did, the duel is a draw. Anyone can call it.
    /// @dev Takes the same KMS-signed (lost0, lost1) decryption as `finish` and only applies while both
    ///      are false. Otherwise a player who already lost could seal orders, wait for the winner to stop
    ///      playing a finished game, and steal a forfeit win.
    /// @param duelId the duel
    /// @param cleartexts ABI-encoded (lost0, lost1) from the public decryption
    /// @param proof the KMS decryption proof
    function claimTimeout(uint256 duelId, bytes calldata cleartexts, bytes calldata proof) external {
        Duel storage d = _duels[duelId];
        if (d.status != Status.Active) revert WrongStatus();
        if (block.timestamp <= d.deadline) revert DeadlineNotPassed();
        (bool lost0, bool lost1) = _provenStatus(d, cleartexts, proof);
        if (lost0 || lost1) revert UseFinish();
        bool c0 = d.sides[0].committed;
        bool c1 = d.sides[1].committed;
        Outcome outcome =
            c0 && !c1
                ? Outcome.Side0Wins
                : c1 && !c0
                    ? Outcome.Side1Wins
                    : Outcome.Draw;
        _end(duelId, d, outcome, Reason.Forfeit);
    }

    /// @notice End the duel with a KMS-signed public decryption of (lost0, lost1).
    /// @param duelId the duel
    /// @param cleartexts ABI-encoded (lost0, lost1) from the public decryption
    /// @param proof the KMS decryption proof
    function finish(uint256 duelId, bytes calldata cleartexts, bytes calldata proof) external {
        Duel storage d = _duels[duelId];
        if (d.status != Status.Active) revert WrongStatus();
        (bool lost0, bool lost1) = _provenStatus(d, cleartexts, proof);

        if (lost0 && lost1) _end(duelId, d, Outcome.Draw, Reason.Throne);
        else if (lost0) _end(duelId, d, Outcome.Side1Wins, Reason.Throne);
        else if (lost1) _end(duelId, d, Outcome.Side0Wins, Reason.Throne);
        else if (d.turn >= MAX_TURNS) _end(duelId, d, Outcome.Draw, Reason.TurnLimit);
        else revert NotOver();
    }

    // ---------------------------------------------------------------------------------------------
    // Views (handles; decrypt with the relayer SDK)
    // ---------------------------------------------------------------------------------------------

    /// @notice Public state of a duel.
    /// @param duelId the duel
    /// @return players side 0 and side 1
    /// @return turn the current turn
    /// @return status Open, Active, Over or Cancelled
    /// @return outcome None until the duel ends
    /// @return reason how it ended
    /// @return deadline when the current turn times out
    /// @return committed which sides sealed this turn
    /// @return staked which sides placed a wager
    function duelInfo(
        uint256 duelId
    )
        external
        view
        returns (
            address[2] memory players,
            uint8 turn,
            Status status,
            Outcome outcome,
            Reason reason,
            uint64 deadline,
            bool[2] memory committed,
            bool[2] memory staked
        )
    {
        Duel storage d = _duels[duelId];
        for (uint8 i = 0; i < 2; ++i) {
            players[i] = d.sides[i].player;
            committed[i] = d.sides[i].committed;
            staked[i] = d.sides[i].staked;
        }
        return (players, d.turn, d.status, d.outcome, d.reason, d.deadline, committed, staked);
    }

    /// @notice A side's armies [r0, c0, s0, r1, c1, s1] and throne [hqR, hqC]. Only that player can
    ///         decrypt them, until the duel ends and they become public.
    /// @param duelId the duel
    /// @param side 0 or 1
    /// @return h encrypted handles
    function sideHandles(uint256 duelId, uint8 side) external view returns (bytes32[8] memory h) {
        Side storage s = _duels[duelId].sides[side];
        for (uint8 m = 0; m < 2; ++m) {
            h[m * 3] = FHE.toBytes32(s.armies[m].r);
            h[m * 3 + 1] = FHE.toBytes32(s.armies[m].c);
            h[m * 3 + 2] = FHE.toBytes32(s.armies[m].s);
        }
        h[6] = FHE.toBytes32(s.hqR);
        h[7] = FHE.toBytes32(s.hqC);
    }

    /// @notice What a side can see of the opponent's armies [r0, c0, r1, c1]. DEAD (31) = unseen.
    /// @param duelId the duel
    /// @param side 0 or 1
    /// @return h encrypted handles
    function viewHandles(uint256 duelId, uint8 side) external view returns (bytes32[4] memory h) {
        Side storage s = _duels[duelId].sides[side];
        for (uint8 k = 0; k < 2; ++k) {
            h[k * 2] = FHE.toBytes32(s.viewR[k]);
            h[k * 2 + 1] = FHE.toBytes32(s.viewC[k]);
        }
    }

    /// @notice Public flags [lost0, lost1].
    /// @param duelId the duel
    /// @return h publicly decryptable handles
    function statusHandles(uint256 duelId) external view returns (bytes32[2] memory h) {
        Duel storage d = _duels[duelId];
        h[0] = FHE.toBytes32(d.sides[0].lost);
        h[1] = FHE.toBytes32(d.sides[1].lost);
    }

    /// @notice A side's encrypted wager (bytes32(0) if none).
    /// @param duelId the duel
    /// @param side 0 or 1
    /// @return the handle
    function stakeHandle(uint256 duelId, uint8 side) external view returns (bytes32) {
        return FHE.toBytes32(_duels[duelId].sides[side].stake);
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    function _provenStatus(
        Duel storage d,
        bytes calldata cleartexts,
        bytes calldata proof
    ) private returns (bool lost0, bool lost1) {
        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(d.sides[0].lost);
        handles[1] = FHE.toBytes32(d.sides[1].lost);
        FHE.checkSignatures(handles, cleartexts, proof);
        (lost0, lost1) = abi.decode(cleartexts, (bool, bool));
    }

    function _sideOf(Duel storage d, address who) private view returns (uint8) {
        if (d.sides[0].player == who) return 0;
        if (d.sides[1].player == who && who != address(0)) return 1;
        revert NotInDuel();
    }

    function _setupSide(Side storage me, euint8 s0, euint8 s1) private {
        euint8 a = FHE.min(s0, STRENGTH_BUDGET);
        euint8 b = FHE.min(s1, STRENGTH_BUDGET);
        ebool fair = FHE.le(FHE.add(a, b), STRENGTH_BUDGET);
        euint8 half = FHE.asEuint8(STRENGTH_BUDGET / 2);
        me.armies[0] = Army(me.hqR, me.hqC, FHE.select(fair, a, half));
        me.armies[1] = Army(me.hqR, me.hqC, FHE.select(fair, b, half));
        euint8 unseen = FHE.asEuint8(DEAD);
        me.viewR[0] = unseen;
        me.viewR[1] = unseen;
        me.viewC[0] = unseen;
        me.viewC[1] = unseen;
        // A distinct "false" per side, so the two public status flags are different handles.
        me.lost = FHE.eq(me.hqR, DEAD);
        _grant(me);
    }

    function _resolve(uint256 duelId, Duel storage d) private {
        Side storage a = d.sides[0];
        Side storage b = d.sides[1];
        euint8 dead = FHE.asEuint8(DEAD);
        euint8 zero = FHE.asEuint8(0);

        // 1. Everyone moves at once.
        for (uint8 m = 0; m < 2; ++m) {
            _move(a.armies[m], a.orders[m]);
            _move(b.armies[m], b.orders[m]);
        }
        // 2. Battles wherever armies of both sides share a cell.
        for (uint8 m = 0; m < 2; ++m) {
            for (uint8 k = 0; k < 2; ++k) {
                _battle(a.armies[m], b.armies[k], dead, zero);
            }
        }
        // 3. Thrones: a side falls if a real enemy army stands on its throne or both its armies died.
        ebool aFalls = _thronesFall(a, b);
        ebool bFalls = _thronesFall(b, a);
        a.lost = FHE.or(a.lost, aFalls);
        b.lost = FHE.or(b.lost, bFalls);
        // 4. Vision, both ways.
        _vision(a, b, dead);
        _vision(b, a, dead);

        a.committed = false;
        b.committed = false;
        d.turn += 1;
        d.deadline = uint64(block.timestamp) + TURN_TIMEOUT;
        _grant(a);
        _grant(b);
        emit TurnResolved(duelId, d.turn);
    }

    function _move(Army storage a, euint8 order) private {
        ebool alive = FHE.lt(a.r, SIZE);
        ebool n = FHE.and(FHE.and(FHE.eq(order, 1), FHE.gt(a.r, 0)), alive);
        ebool s = FHE.and(FHE.eq(order, 2), FHE.lt(a.r, MAX_ROW));
        ebool w = FHE.and(FHE.and(FHE.eq(order, 3), FHE.gt(a.c, 0)), alive);
        ebool e = FHE.and(FHE.eq(order, 4), FHE.lt(a.c, MAX_ROW));
        a.r = FHE.sub(FHE.add(a.r, FHE.asEuint8(s)), FHE.asEuint8(n));
        a.c = FHE.sub(FHE.add(a.c, FHE.asEuint8(e)), FHE.asEuint8(w));
    }

    function _battle(Army storage m, Army storage f, euint8 dead, euint8 zero) private {
        ebool meet = FHE.and(FHE.eq(m.r, f.r), FHE.eq(m.c, f.c));
        ebool mWins = FHE.gt(m.s, f.s);
        ebool fWins = FHE.gt(f.s, m.s);
        euint8 ms = FHE.select(mWins, FHE.sub(m.s, f.s), zero);
        euint8 fs = FHE.select(fWins, FHE.sub(f.s, m.s), zero);
        m.s = FHE.select(meet, ms, m.s);
        f.s = FHE.select(meet, fs, f.s);
        ebool mDies = FHE.and(meet, FHE.not(mWins));
        ebool fDies = FHE.and(meet, FHE.not(fWins));
        m.r = FHE.select(mDies, dead, m.r);
        m.c = FHE.select(mDies, dead, m.c);
        f.r = FHE.select(fDies, dead, f.r);
        f.c = FHE.select(fDies, dead, f.c);
    }

    function _thronesFall(Side storage me, Side storage foe) private returns (ebool) {
        ebool taken = FHE.or(_occupies(foe.armies[0], me.hqR, me.hqC), _occupies(foe.armies[1], me.hqR, me.hqC));
        ebool wiped = FHE.and(FHE.eq(me.armies[0].r, DEAD), FHE.eq(me.armies[1].r, DEAD));
        return FHE.or(taken, wiped);
    }

    function _occupies(Army storage a, euint8 r, euint8 c) private returns (ebool) {
        return FHE.and(FHE.and(FHE.eq(a.r, r), FHE.eq(a.c, c)), FHE.gt(a.s, 0));
    }

    /// @dev `me` sees each foe army within Chebyshev distance 1 of one of its living armies.
    function _vision(Side storage me, Side storage foe, euint8 dead) private {
        euint8[2] memory r1;
        euint8[2] memory c1;
        for (uint8 m = 0; m < 2; ++m) {
            r1[m] = FHE.add(me.armies[m].r, 1);
            c1[m] = FHE.add(me.armies[m].c, 1);
        }
        for (uint8 k = 0; k < 2; ++k) {
            Army storage f = foe.armies[k];
            ebool seen = _seenBy(me, f, r1, c1);
            me.viewR[k] = FHE.select(seen, f.r, dead);
            me.viewC[k] = FHE.select(seen, f.c, dead);
        }
    }

    /// @dev |x - y| <= 1  <=>  x <= y + 1 && y <= x + 1 (no abs, no wraparound for 0..5 and 31).
    function _seenBy(
        Side storage me,
        Army storage f,
        euint8[2] memory r1,
        euint8[2] memory c1
    ) private returns (ebool seen) {
        euint8 fr1 = FHE.add(f.r, 1);
        euint8 fc1 = FHE.add(f.c, 1);
        seen = FHE.and(
            FHE.and(FHE.le(f.r, r1[0]), FHE.le(me.armies[0].r, fr1)),
            FHE.and(FHE.le(f.c, c1[0]), FHE.le(me.armies[0].c, fc1))
        );
        ebool near1 = FHE.and(
            FHE.and(FHE.le(f.r, r1[1]), FHE.le(me.armies[1].r, fr1)),
            FHE.and(FHE.le(f.c, c1[1]), FHE.le(me.armies[1].c, fc1))
        );
        seen = FHE.or(seen, near1);
    }

    function _grant(Side storage s) private {
        address p = s.player;
        for (uint8 m = 0; m < 2; ++m) {
            _own(s.armies[m].r, p);
            _own(s.armies[m].c, p);
            _own(s.armies[m].s, p);
            _own(s.viewR[m], p);
            _own(s.viewC[m], p);
        }
        _own(s.hqR, p);
        _own(s.hqC, p);
        FHE.allowThis(s.lost);
        FHE.makePubliclyDecryptable(s.lost);
    }

    function _own(euint8 v, address p) private {
        FHE.allowThis(v);
        FHE.allow(v, p);
    }

    function _end(uint256 duelId, Duel storage d, Outcome outcome, Reason reason) private {
        d.status = Status.Over;
        d.outcome = outcome;
        d.reason = reason;
        Side storage a = d.sides[0];
        Side storage b = d.sides[1];

        // Wagers: the winner takes both sealed stakes; a draw refunds each.
        if (outcome == Outcome.Draw) {
            _refund(a);
            _refund(b);
            recordOf[a.player].draws += 1;
            recordOf[b.player].draws += 1;
        } else {
            Side storage winner = outcome == Outcome.Side0Wins ? a : b;
            Side storage loser = outcome == Outcome.Side0Wins ? b : a;
            if (a.staked || b.staked) {
                euint64 pot = FHE.add(a.stake, b.stake);
                FHE.allowTransient(pot, address(embers));
                embers.confidentialTransfer(winner.player, pot);
            }
            recordOf[winner.player].wins += 1;
            recordOf[loser.player].losses += 1;
        }

        // The fog lifts for both players and everyone watching.
        for (uint8 i = 0; i < 2; ++i) {
            Side storage s = d.sides[i];
            for (uint8 m = 0; m < 2; ++m) {
                FHE.makePubliclyDecryptable(s.armies[m].r);
                FHE.makePubliclyDecryptable(s.armies[m].c);
                FHE.makePubliclyDecryptable(s.armies[m].s);
            }
            FHE.makePubliclyDecryptable(s.hqR);
            FHE.makePubliclyDecryptable(s.hqC);
        }
        emit DuelOver(duelId, outcome, reason, d.turn);
    }

    function _refund(Side storage s) private {
        if (!s.staked) return;
        FHE.allowTransient(s.stake, address(embers));
        embers.confidentialTransfer(s.player, s.stake);
    }
}
