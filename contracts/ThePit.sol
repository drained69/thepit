// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title ThePit: a fog-of-war strategy game where even the developer cannot see the map
/// @notice You command two armies and hide a throne in the bottom half of a 6x6 pit. Two warlords
///         (the House) hide their thrones in the top corners and move their own armies. Every position,
///         every strength and every warlord decision is an FHE ciphertext. You only ever see your own
///         units, plus enemy armies standing next to yours. Capture both enemy thrones to win.
/// @dev Board cells are (row, col) with 0 <= row, col <= 5. A dead army sits at (DEAD, DEAD).
///      Each turn is two transactions: `commitOrders` (your moves + warlord moves) and `resolve`
///      (battles, throne captures, vision). The split keeps each transaction under the 20M HCU cap.
///      Embers (an ERC-7984 confidential token) add an encrypted stake and paid scouting on top.
/// @author ThePit
contract ThePit is ZamaEthereumConfig {
    // ---------------------------------------------------------------------------------------------
    // Rules
    // ---------------------------------------------------------------------------------------------

    /// @notice Side length of the square board.
    uint8 public constant SIZE = 6;
    /// @notice Highest row or column index.
    uint8 public constant MAX_ROW = SIZE - 1;
    /// @notice Row and column of a dead army, and the "unseen" value in views.
    uint8 public constant DEAD = 31;
    /// @notice Turn limit; reaching it without falling is a Survived outcome.
    uint8 public constant MAX_TURNS = 30;
    /// @notice Total strength you split between your two armies. 0 makes an army a decoy.
    uint8 public constant STRENGTH_BUDGET = 12;
    /// @notice Armies per player.
    uint8 public constant ARMIES = 2;
    /// @notice House armies: foes 0 and 1 belong to the West warlord, 2 and 3 to the East.
    uint8 public constant FOES = 4; // foes 0,1 belong to warlord 0; foes 2,3 to warlord 1

    /// @notice Largest stake accepted (larger encrypted stakes are clamped to it).
    uint64 public constant MAX_STAKE = 50;
    /// @notice A Victory pays this multiple of the stake; Survived refunds it; Defeat keeps it.
    uint64 public constant VICTORY_MULTIPLIER = 3;
    /// @notice Embers to learn the true strength of a foe you can currently see.
    uint64 public constant SCOUT_PRICE = 5;
    /// @notice Intel value meaning "unknown" (not scouted, not visible when scouted, or unpaid).
    uint8 public constant UNKNOWN = 255;

    /* solhint-disable immutable-vars-naming */
    /// @notice The confidential token used for stakes and scouting.
    /// @dev Lower-case on purpose: the public getter `embers()` is part of the ABI.
    IERC7984 public immutable embers;
    /* solhint-enable immutable-vars-naming */

    // Orders: 0 hold, 1 north (row-1), 2 south (row+1), 3 west (col-1), 4 east (col+1)

    enum Phase {
        Orders,
        Resolve,
        Over
    }

    enum Outcome {
        None,
        Victory, // both thrones captured
        Defeat, // your throne fell or both armies died
        Survived // reached MAX_TURNS without falling
    }

    struct Army {
        euint8 r;
        euint8 c;
        euint8 s;
    }

    struct Game {
        address player;
        uint8 turn;
        Phase phase;
        Outcome outcome;
        euint8 hqR;
        euint8 hqC;
        ebool lost;
        Army[2] mine;
        Army[4] foes;
        euint8[2] foeHqR;
        euint8[2] foeHqC;
        euint8[2] aggression;
        ebool[2] down;
        euint8[4] viewR;
        euint8[4] viewC;
        bool staked;
        euint64 stake;
        euint8[4] intel;
        euint8[4] intelTurn; // encrypted: when you scouted is your secret too
        uint8 difficulty;
    }

    mapping(uint256 gameId => Game game) private _games;
    /// @notice The most recent game each player started.
    mapping(address player => uint256 gameId) public latestGameOf;
    /// @notice Number of games started; game ids run from 1 to gameCount.
    uint256 public gameCount;

    // ---------------------------------------------------------------------------------------------
    // Hall of Fame (public, cleartext: only proven outcomes ever reach it)
    // ---------------------------------------------------------------------------------------------

    /// @notice 0 Easy, 1 Normal, 2 Hard: how often the warlords hunt your throne (0-1, 1-2, 2-3 in 4).
    uint8 public constant MAX_DIFFICULTY = 2;
    /// @notice Size of the fastest-victories board.
    uint8 public constant HALL_SIZE = 10;

    struct Stats {
        uint32 finished;
        uint32 victories;
        uint32 defeats;
        uint32 survived;
        uint8 bestVictoryTurns; // 0 = no victory yet
    }

    struct Record {
        address player;
        uint64 gameId;
        uint8 turns;
        uint8 difficulty;
    }

    /// @notice Proven results per player.
    mapping(address player => Stats stats) public statsOf;
    /// @dev Sorted: harder first, then fewer turns, then earlier game.
    Record[] private _hall;

    /// @notice A game began.
    /// @param gameId the new game
    /// @param player who plays it
    /// @param difficulty 0 Easy, 1 Normal, 2 Hard
    event GameStarted(uint256 indexed gameId, address indexed player, uint8 difficulty);
    /// @notice The player sealed orders and the warlords moved.
    /// @param gameId the game
    /// @param turn the turn being played
    event OrdersSealed(uint256 indexed gameId, uint8 turn);
    /// @notice Battles, thrones and vision were resolved.
    /// @param gameId the game
    /// @param turn the new turn number
    event TurnResolved(uint256 indexed gameId, uint8 turn);
    /// @notice The outcome was proven with KMS signatures and the fog lifted.
    /// @param gameId the game
    /// @param player who played it
    /// @param outcome Victory, Defeat or Survived
    /// @param turn the final turn
    /// @param difficulty the game's difficulty
    event GameOver(uint256 indexed gameId, address indexed player, Outcome outcome, uint8 turn, uint8 difficulty);
    /// @notice The player sealed a stake (the amount stays encrypted).
    /// @param gameId the game
    event Staked(uint256 indexed gameId);
    /// @notice The player scouted (which foe, and whether it paid, stay encrypted).
    /// @param gameId the game
    /// @param turn the turn it happened
    event Scouted(uint256 indexed gameId, uint8 turn); // which foe stays encrypted
    /// @notice A stake was settled (the amount stays encrypted).
    /// @param gameId the game
    /// @param multiplier 3 for Victory, 1 for Survived
    event PaidOut(uint256 indexed gameId, uint64 multiplier);

    error NotPlayer();
    error WrongPhase();
    error NotOver();
    error UnknownGame();
    error AlreadyStaked();
    error BadDifficulty();

    constructor(IERC7984 embers_) {
        embers = embers_;
    }

    modifier onlyPlayer(uint256 gameId) {
        if (_games[gameId].player != msg.sender) revert NotPlayer();
        _;
    }

    // ---------------------------------------------------------------------------------------------
    // Start
    // ---------------------------------------------------------------------------------------------

    /// @notice Start a game.
    /// @param difficulty 0 Easy, 1 Normal, 2 Hard (public; the warlords' exact temper stays encrypted)
    /// @param hqRow encrypted throne row, clamped to rows 3..5 (your half)
    /// @param hqCol encrypted throne column, clamped to 0..5
    /// @param s0 encrypted strength of army 0
    /// @param s1 encrypted strength of army 1. If s0 + s1 > STRENGTH_BUDGET both become 6.
    /// @param proof input proof from the relayer SDK
    /// @return gameId the new game
    function startGame(
        uint8 difficulty,
        externalEuint8 hqRow,
        externalEuint8 hqCol,
        externalEuint8 s0,
        externalEuint8 s1,
        bytes calldata proof
    ) external returns (uint256 gameId) {
        if (difficulty > MAX_DIFFICULTY) revert BadDifficulty();
        gameId = ++gameCount;
        Game storage g = _games[gameId];
        g.player = msg.sender;
        g.difficulty = difficulty;
        latestGameOf[msg.sender] = gameId;

        // Your throne, kept in your half of the pit.
        g.hqR = FHE.max(FHE.min(FHE.fromExternal(hqRow, proof), MAX_ROW), 3);
        g.hqC = FHE.min(FHE.fromExternal(hqCol, proof), MAX_ROW);
        _setupArmies(g, FHE.fromExternal(s0, proof), FHE.fromExternal(s1, proof));
        _setupHouse(g);

        _grantAll(g);
        emit GameStarted(gameId, msg.sender, difficulty);
    }

    /// @dev Your strengths, within budget. A 0 is a decoy that looks exactly like a real army.
    function _setupArmies(Game storage g, euint8 s0, euint8 s1) private {
        euint8 a = FHE.min(s0, STRENGTH_BUDGET);
        euint8 b = FHE.min(s1, STRENGTH_BUDGET);
        ebool fair = FHE.le(FHE.add(a, b), STRENGTH_BUDGET);
        euint8 half = FHE.asEuint8(STRENGTH_BUDGET / 2);
        g.mine[0] = Army(g.hqR, g.hqC, FHE.select(fair, a, half));
        g.mine[1] = Army(g.hqR, g.hqC, FHE.select(fair, b, half));
    }

    /// @dev The House: thrones hidden in a 2x2 corner each, armies scattered near them, random
    ///      strengths (0 = a warlord decoy) and a random temper. Nobody can read any of it.
    ///      Tuned with scripts/balance.mjs: a blind scripted raider wins ~40-65%, turtling never wins.
    function _setupHouse(Game storage g) private {
        for (uint8 w = 0; w < 2; ++w) {
            // Anywhere in a 3x3 zone: rows 0..2, cols 0..2 (West) or 3..5 (East).
            g.foeHqR[w] = FHE.rem(FHE.randEuint8(), 3);
            g.foeHqC[w] = FHE.add(FHE.rem(FHE.randEuint8(), 3), w == 0 ? 0 : 3);
            // Temper: Easy 0-1, Normal 1-2, Hard 2-3. The attacker chases your throne (temper+1)/4 of the
            // time; the guard returns to its own throne temper/4 of the time.
            g.aggression[w] = FHE.add(FHE.randEuint8(2), g.difficulty);
            // Distinct "false" handles per flag (a trivial asEbool(false) would be one shared handle,
            // and the three status flags must be separate handles for the public decryption proof).
            g.down[w] = FHE.eq(g.foeHqR[w], DEAD);
            _spawnFoe(g.foes[w * 2], w, false); // attacker
            _spawnFoe(g.foes[w * 2 + 1], w, true); // guard
        }
        g.lost = FHE.eq(g.hqR, DEAD);

        euint8 unseen = FHE.asEuint8(DEAD);
        euint8 unknown = FHE.asEuint8(UNKNOWN);
        for (uint8 i = 0; i < FOES; ++i) {
            g.viewR[i] = unseen;
            g.viewC[i] = unseen;
            g.intel[i] = unknown;
            g.intelTurn[i] = unseen;
        }
    }

    /// @dev Attackers have strength 0..7 (0 = a warlord decoy); guards are always real, 3..6.
    function _spawnFoe(Army storage f, uint8 w, bool guard) private {
        f.r = FHE.randEuint8(2); // rows 0..1
        f.c = FHE.add(FHE.randEuint8(4), w == 0 ? 0 : 2); // cols 0..3 or 2..5
        f.s = guard ? FHE.add(FHE.randEuint8(4), 3) : FHE.randEuint8(8);
    }

    // ---------------------------------------------------------------------------------------------
    // Embers: encrypted stake and paid scouting (ERC-7984)
    // ---------------------------------------------------------------------------------------------

    /// @notice Stake an encrypted amount of embers on this descent, before your first turn.
    ///         Nobody, not even the House, learns how much you staked. Requires
    ///         `embers.setOperator(address(this), until)` first. If your balance is too low the
    ///         ERC-7984 transfer moves 0 and your stake is simply 0.
    /// @param gameId your game
    /// @param amount encrypted stake (clamped to MAX_STAKE)
    /// @param proof input proof from the relayer SDK
    function placeStake(uint256 gameId, externalEuint64 amount, bytes calldata proof) external onlyPlayer(gameId) {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Orders || g.turn != 0) revert WrongPhase();
        if (g.staked) revert AlreadyStaked();
        euint64 wanted = FHE.min(FHE.fromExternal(amount, proof), MAX_STAKE);
        FHE.allowTransient(wanted, address(embers));
        euint64 taken = embers.confidentialTransferFrom(msg.sender, address(this), wanted);
        g.stake = taken;
        g.staked = true;
        FHE.allowThis(taken);
        FHE.allow(taken, msg.sender);
        emit Staked(gameId);
    }

    /// @notice Pay SCOUT_PRICE embers to learn the true strength of one foe, as it is right now.
    ///         Which foe you scout is itself encrypted, so nobody learns where your attention is.
    ///         You are only charged if that foe is currently in sight and you can pay; otherwise nothing
    ///         changes. Choice, payment, check and reveal all happen under encryption.
    /// @param gameId your game
    /// @param foe encrypted foe index 0..3 (anything else scouts nothing and costs nothing)
    /// @param proof input proof from the relayer SDK
    function scout(uint256 gameId, externalEuint8 foe, bytes calldata proof) external onlyPlayer(gameId) {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Orders) revert WrongPhase();
        euint8 pick = FHE.fromExternal(foe, proof);

        ebool[4] memory chosen;
        ebool target = FHE.asEbool(false);
        for (uint8 i = 0; i < FOES; ++i) {
            chosen[i] = FHE.eq(pick, i);
            target = FHE.or(target, FHE.and(chosen[i], FHE.ne(g.viewR[i], DEAD)));
        }
        euint64 price = FHE.select(target, FHE.asEuint64(SCOUT_PRICE), FHE.asEuint64(0));
        FHE.allowTransient(price, address(embers));
        euint64 paid = embers.confidentialTransferFrom(msg.sender, address(this), price);
        ebool ok = FHE.and(target, FHE.eq(paid, SCOUT_PRICE));

        euint8 now_ = FHE.asEuint8(g.turn);
        for (uint8 i = 0; i < FOES; ++i) {
            ebool hit = FHE.and(chosen[i], ok);
            g.intel[i] = FHE.select(hit, g.foes[i].s, g.intel[i]);
            g.intelTurn[i] = FHE.select(hit, now_, g.intelTurn[i]);
            _own(g.intel[i], msg.sender);
            _own(g.intelTurn[i], msg.sender);
        }
        emit Scouted(gameId, g.turn);
    }

    // ---------------------------------------------------------------------------------------------
    // Turn, part 1: sealed orders
    // ---------------------------------------------------------------------------------------------

    /// @notice Seal your orders for this turn. The warlords move in the same transaction.
    /// @param gameId your game
    /// @param order0 encrypted order for army A: 0 hold, 1 north, 2 south, 3 west, 4 east
    /// @param order1 encrypted order for army B
    /// @param proof input proof from the relayer SDK
    function commitOrders(
        uint256 gameId,
        externalEuint8 order0,
        externalEuint8 order1,
        bytes calldata proof
    ) external onlyPlayer(gameId) {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Orders) revert WrongPhase();

        _moveMine(g.mine[0], FHE.fromExternal(order0, proof));
        _moveMine(g.mine[1], FHE.fromExternal(order1, proof));

        for (uint8 i = 0; i < FOES; ++i) {
            _moveFoe(g, i);
        }

        g.phase = Phase.Resolve;
        _grantAll(g);
        emit OrdersSealed(gameId, g.turn);
    }

    // ---------------------------------------------------------------------------------------------
    // Turn, part 2: the pit resolves
    // ---------------------------------------------------------------------------------------------

    /// @notice Resolve battles, throne captures and your vision for this turn.
    /// @param gameId your game
    function resolve(uint256 gameId) external onlyPlayer(gameId) {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Resolve) revert WrongPhase();

        euint8 dead = FHE.asEuint8(DEAD);
        euint8 zero = FHE.asEuint8(0);

        // 1. Battles: wherever one of your armies shares a cell with a foe.
        for (uint8 m = 0; m < ARMIES; ++m) {
            for (uint8 f = 0; f < FOES; ++f) {
                _battle(g.mine[m], g.foes[f], dead, zero);
            }
        }

        // 2. Thrones. A decoy (strength 0) cannot capture anything.
        _thrones(g, dead, zero);

        // 3. Vision: you see a foe only if it stands within one cell (incl. diagonals) of a living army.
        _vision(g, dead);

        g.turn += 1;
        g.phase = Phase.Orders;
        _grantAll(g);
        emit TurnResolved(gameId, g.turn);
    }

    // ---------------------------------------------------------------------------------------------
    // End: prove the outcome, then lift the fog
    // ---------------------------------------------------------------------------------------------

    /// @notice End the game with a KMS-signed public decryption of (lost, down[0], down[1]).
    /// @dev Get `cleartexts` and `proof` from the relayer's publicDecrypt on `statusHandles(gameId)`.
    ///      Reverts if nobody has won or lost and the turn limit has not been reached.
    /// @param gameId the game to end
    /// @param cleartexts ABI-encoded (lost, down0, down1) from the public decryption
    /// @param proof the KMS decryption proof
    function finish(uint256 gameId, bytes calldata cleartexts, bytes calldata proof) external {
        Game storage g = _games[gameId];
        if (g.player == address(0)) revert UnknownGame();
        if (g.phase != Phase.Orders) revert WrongPhase();

        bytes32[] memory handles = new bytes32[](3);
        handles[0] = FHE.toBytes32(g.lost);
        handles[1] = FHE.toBytes32(g.down[0]);
        handles[2] = FHE.toBytes32(g.down[1]);
        FHE.checkSignatures(handles, cleartexts, proof);
        (bool lost, bool down0, bool down1) = abi.decode(cleartexts, (bool, bool, bool));

        Outcome outcome;
        if (lost) outcome = Outcome.Defeat;
        else if (down0 && down1) outcome = Outcome.Victory;
        else if (g.turn >= MAX_TURNS) outcome = Outcome.Survived;
        else revert NotOver();

        g.outcome = outcome;
        g.phase = Phase.Over;

        _payout(g, gameId, outcome);
        _record(g, gameId, outcome);
        _liftFog(g);
        emit GameOver(gameId, g.player, outcome, g.turn, g.difficulty);
    }

    /// @dev Stats for every proven outcome; victories may enter the fastest-victories board.
    function _record(Game storage g, uint256 gameId, Outcome outcome) private {
        Stats storage st = statsOf[g.player];
        st.finished += 1;
        if (outcome == Outcome.Defeat) {
            st.defeats += 1;
            return;
        }
        if (outcome == Outcome.Survived) {
            st.survived += 1;
            return;
        }
        st.victories += 1;
        if (st.bestVictoryTurns == 0 || g.turn < st.bestVictoryTurns) st.bestVictoryTurns = g.turn;

        Record memory rec = Record(g.player, uint64(gameId), g.turn, g.difficulty);
        uint256 n = _hall.length;
        if (n == HALL_SIZE && !_better(rec, _hall[n - 1])) return;
        if (n < HALL_SIZE) {
            _hall.push(rec);
            n += 1;
        } else {
            _hall[n - 1] = rec;
        }
        // Bubble the new record up into place.
        for (uint256 i = n - 1; i > 0 && _better(_hall[i], _hall[i - 1]); --i) {
            Record memory tmp = _hall[i - 1];
            _hall[i - 1] = _hall[i];
            _hall[i] = tmp;
        }
    }

    function _better(Record memory a, Record memory b) private pure returns (bool) {
        if (a.difficulty != b.difficulty) return a.difficulty > b.difficulty;
        if (a.turns != b.turns) return a.turns < b.turns;
        return a.gameId < b.gameId;
    }

    /// @notice The fastest victories, hardest first.
    /// @return the records, best first
    function hallOfFame() external view returns (Record[] memory) {
        return _hall;
    }

    /// @dev Victory pays VICTORY_MULTIPLIER x stake, Survived refunds, Defeat keeps it. Amounts stay
    ///      encrypted. If the bankroll cannot cover a payout, ERC-7984 transfers 0 instead of reverting.
    function _payout(Game storage g, uint256 gameId, Outcome outcome) private {
        if (!g.staked) return;
        uint64 multiplier =
            outcome == Outcome.Victory
                ? VICTORY_MULTIPLIER
                : outcome == Outcome.Survived
                    ? 1
                    : 0;
        if (multiplier == 0) return;
        euint64 payout = FHE.mul(g.stake, multiplier);
        FHE.allowTransient(payout, address(embers));
        embers.confidentialTransfer(g.player, payout);
        emit PaidOut(gameId, multiplier);
    }

    /// @dev The fog lifts: every hidden value of this game becomes publicly decryptable.
    function _liftFog(Game storage g) private {
        for (uint8 i = 0; i < FOES; ++i) {
            FHE.makePubliclyDecryptable(g.foes[i].r);
            FHE.makePubliclyDecryptable(g.foes[i].c);
            FHE.makePubliclyDecryptable(g.foes[i].s);
        }
        for (uint8 w = 0; w < 2; ++w) {
            FHE.makePubliclyDecryptable(g.foeHqR[w]);
            FHE.makePubliclyDecryptable(g.foeHqC[w]);
            FHE.makePubliclyDecryptable(g.aggression[w]);
        }
        for (uint8 m = 0; m < ARMIES; ++m) {
            FHE.makePubliclyDecryptable(g.mine[m].r);
            FHE.makePubliclyDecryptable(g.mine[m].c);
            FHE.makePubliclyDecryptable(g.mine[m].s);
        }
        FHE.makePubliclyDecryptable(g.hqR);
        FHE.makePubliclyDecryptable(g.hqC);
    }

    // ---------------------------------------------------------------------------------------------
    // Views (handles only; decrypt them with the relayer SDK)
    // ---------------------------------------------------------------------------------------------

    /// @notice Public state of a game.
    /// @param gameId the game
    /// @return player who plays it
    /// @return turn the current turn
    /// @return phase Orders, Resolve or Over
    /// @return outcome None until proven
    function gameInfo(uint256 gameId) external view returns (address player, uint8 turn, Phase phase, Outcome outcome) {
        Game storage g = _games[gameId];
        return (g.player, g.turn, g.phase, g.outcome);
    }

    /// @notice Difficulty a game was started with.
    /// @param gameId the game
    /// @return 0 Easy, 1 Normal, 2 Hard
    function difficultyOf(uint256 gameId) external view returns (uint8) {
        return _games[gameId].difficulty;
    }

    /// @notice Your two armies as [r0, c0, s0, r1, c1, s1] plus throne [hqR, hqC]. Decryptable by the player.
    /// @param gameId the game
    /// @return h encrypted handles
    function myHandles(uint256 gameId) external view returns (bytes32[8] memory h) {
        Game storage g = _games[gameId];
        for (uint8 m = 0; m < ARMIES; ++m) {
            h[m * 3] = FHE.toBytes32(g.mine[m].r);
            h[m * 3 + 1] = FHE.toBytes32(g.mine[m].c);
            h[m * 3 + 2] = FHE.toBytes32(g.mine[m].s);
        }
        h[6] = FHE.toBytes32(g.hqR);
        h[7] = FHE.toBytes32(g.hqC);
    }

    /// @notice What you can see of the four foes as [r0, c0, r1, c1, ...]. DEAD (31) means unseen.
    /// @param gameId the game
    /// @return h encrypted handles
    function viewHandles(uint256 gameId) external view returns (bytes32[8] memory h) {
        Game storage g = _games[gameId];
        for (uint8 i = 0; i < FOES; ++i) {
            h[i * 2] = FHE.toBytes32(g.viewR[i]);
            h[i * 2 + 1] = FHE.toBytes32(g.viewC[i]);
        }
    }

    /// @notice Your encrypted stake (bytes32(0) if none) and scouting intel [s0..s3] with the encrypted
    ///         turn each was bought. Intel UNKNOWN (255) means never scouted.
    /// @param gameId the game
    /// @return staked whether a stake was placed
    /// @return stake encrypted stake handle
    /// @return intel encrypted scouted strengths
    /// @return intelTurn encrypted turn each intel was bought
    function embersHandles(
        uint256 gameId
    ) external view returns (bool staked, bytes32 stake, bytes32[4] memory intel, bytes32[4] memory intelTurn) {
        Game storage g = _games[gameId];
        staked = g.staked;
        stake = FHE.toBytes32(g.stake);
        for (uint8 i = 0; i < FOES; ++i) {
            intel[i] = FHE.toBytes32(g.intel[i]);
            intelTurn[i] = FHE.toBytes32(g.intelTurn[i]);
        }
    }

    /// @notice Public flags [lost, throne0Down, throne1Down]. Anyone can decrypt these.
    /// @param gameId the game
    /// @return h publicly decryptable handles
    function statusHandles(uint256 gameId) external view returns (bytes32[3] memory h) {
        Game storage g = _games[gameId];
        h[0] = FHE.toBytes32(g.lost);
        h[1] = FHE.toBytes32(g.down[0]);
        h[2] = FHE.toBytes32(g.down[1]);
    }

    /// @notice The House's secrets as [foes r,c,s x4 (12), thrones r,c x2 (4), aggression x2 (2)].
    ///         Only decryptable after `finish`.
    /// @param gameId the game
    /// @return h handles, public after `finish`
    function revealHandles(uint256 gameId) external view returns (bytes32[18] memory h) {
        Game storage g = _games[gameId];
        for (uint8 i = 0; i < FOES; ++i) {
            h[i * 3] = FHE.toBytes32(g.foes[i].r);
            h[i * 3 + 1] = FHE.toBytes32(g.foes[i].c);
            h[i * 3 + 2] = FHE.toBytes32(g.foes[i].s);
        }
        for (uint8 w = 0; w < 2; ++w) {
            h[12 + w * 2] = FHE.toBytes32(g.foeHqR[w]);
            h[13 + w * 2] = FHE.toBytes32(g.foeHqC[w]);
            h[16 + w] = FHE.toBytes32(g.aggression[w]);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /// @dev Moves a living army one cell by an encrypted order. Off-board or invalid orders hold.
    function _moveMine(Army storage a, euint8 order) private {
        ebool alive = FHE.lt(a.r, SIZE);
        ebool n = FHE.and(FHE.and(FHE.eq(order, 1), FHE.gt(a.r, 0)), alive);
        ebool s = FHE.and(FHE.eq(order, 2), FHE.lt(a.r, MAX_ROW)); // dead rows (31) fail lt
        ebool w = FHE.and(FHE.and(FHE.eq(order, 3), FHE.gt(a.c, 0)), alive);
        ebool e = FHE.and(FHE.eq(order, 4), FHE.lt(a.c, MAX_ROW));
        _step(a, n, s, w, e);
    }

    /// @dev Warlord brain, fully encrypted: with probability aggression/4 step toward your throne
    ///      (rows first, then columns), otherwise wander in a random direction.
    function _moveFoe(Game storage g, uint8 i) private {
        Army storage a = g.foes[i];
        ebool alive = FHE.lt(a.r, SIZE);
        bool guard = i % 2 == 1;
        euint8 roll = FHE.randEuint8(4);
        // Attackers chase your throne (temper+1)/4 of the time; guards return home temper/4 of the time.
        ebool chase = guard ? FHE.lt(roll, g.aggression[i / 2]) : FHE.le(roll, g.aggression[i / 2]);

        ebool[4] memory toward = guard ? _chaseStep(a, g.foeHqR[i / 2], g.foeHqC[i / 2]) : _chaseStep(a, g.hqR, g.hqC);
        ebool[4] memory wander = _randomStep(a);
        ebool[4] memory go;
        for (uint8 d = 0; d < 4; ++d) {
            go[d] = FHE.and(FHE.select(chase, toward[d], wander[d]), alive);
        }
        _step(a, go[0], go[1], go[2], go[3]);
    }

    /// @dev One step toward (tr, tc): rows first, then columns. Returns [n, s, w, e].
    function _chaseStep(Army storage a, euint8 tr, euint8 tc) private returns (ebool[4] memory d) {
        d[0] = FHE.lt(tr, a.r);
        d[1] = FHE.gt(tr, a.r);
        ebool rowDone = FHE.not(FHE.or(d[0], d[1]));
        d[2] = FHE.and(rowDone, FHE.lt(tc, a.c));
        d[3] = FHE.and(rowDone, FHE.gt(tc, a.c));
    }

    /// @dev One random in-bounds step (or hold at an edge). Returns [n, s, w, e].
    function _randomStep(Army storage a) private returns (ebool[4] memory d) {
        euint8 dir = FHE.randEuint8(4);
        d[0] = FHE.and(FHE.eq(dir, 0), FHE.gt(a.r, 0));
        d[1] = FHE.and(FHE.eq(dir, 1), FHE.lt(a.r, MAX_ROW));
        d[2] = FHE.and(FHE.eq(dir, 2), FHE.gt(a.c, 0));
        d[3] = FHE.and(FHE.eq(dir, 3), FHE.lt(a.c, MAX_ROW));
    }

    function _step(Army storage a, ebool n, ebool s, ebool w, ebool e) private {
        a.r = FHE.sub(FHE.add(a.r, FHE.asEuint8(s)), FHE.asEuint8(n));
        a.c = FHE.sub(FHE.add(a.c, FHE.asEuint8(e)), FHE.asEuint8(w));
    }

    /// @dev Same cell => fight. Stronger survives with (its - their) strength; ties kill both.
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

    function _thrones(Game storage g, euint8 dead, euint8 zero) private {
        // Your throne falls if a real foe stands on it.
        ebool fell = g.lost;
        for (uint8 f = 0; f < FOES; ++f) {
            fell = FHE.or(fell, _occupies(g.foes[f], g.hqR, g.hqC));
        }
        // ...or if both your armies are dead.
        ebool wiped = FHE.and(FHE.eq(g.mine[0].r, DEAD), FHE.eq(g.mine[1].r, DEAD));
        g.lost = FHE.or(fell, wiped);

        // A warlord falls if one of your real armies stands on its throne; its armies collapse.
        for (uint8 w = 0; w < 2; ++w) {
            ebool hit = FHE.or(
                _occupies(g.mine[0], g.foeHqR[w], g.foeHqC[w]),
                _occupies(g.mine[1], g.foeHqR[w], g.foeHqC[w])
            );
            g.down[w] = FHE.or(g.down[w], hit);
            for (uint8 k = 0; k < 2; ++k) {
                Army storage f = g.foes[w * 2 + k];
                f.r = FHE.select(g.down[w], dead, f.r);
                f.c = FHE.select(g.down[w], dead, f.c);
                f.s = FHE.select(g.down[w], zero, f.s);
            }
        }
    }

    function _occupies(Army storage a, euint8 r, euint8 c) private returns (ebool) {
        return FHE.and(FHE.and(FHE.eq(a.r, r), FHE.eq(a.c, c)), FHE.gt(a.s, 0));
    }

    /// @dev For each foe: seen = some living army of yours is within Chebyshev distance 1.
    ///      |x - y| <= 1  <=>  x <= y + 1 && y <= x + 1  (no abs, no wraparound for 0..5 and 31).
    function _vision(Game storage g, euint8 dead) private {
        euint8[2] memory mr1;
        euint8[2] memory mc1;
        for (uint8 m = 0; m < ARMIES; ++m) {
            mr1[m] = FHE.add(g.mine[m].r, 1);
            mc1[m] = FHE.add(g.mine[m].c, 1);
        }
        for (uint8 f = 0; f < FOES; ++f) {
            Army storage foe = g.foes[f];
            euint8 fr1 = FHE.add(foe.r, 1);
            euint8 fc1 = FHE.add(foe.c, 1);
            ebool seen = FHE.asEbool(false);
            for (uint8 m = 0; m < ARMIES; ++m) {
                ebool near = FHE.and(
                    FHE.and(FHE.le(foe.r, mr1[m]), FHE.le(g.mine[m].r, fr1)),
                    FHE.and(FHE.le(foe.c, mc1[m]), FHE.le(g.mine[m].c, fc1))
                );
                seen = FHE.or(seen, near);
            }
            // A dead army at (31,31) "sees" dead foes at (31,31): harmless, both read as unseen.
            g.viewR[f] = FHE.select(seen, foe.r, dead);
            g.viewC[f] = FHE.select(seen, foe.c, dead);
        }
    }

    /// @dev Re-grant ACLs after handles change. Player: own armies, throne, view. Public: status flags.
    function _grantAll(Game storage g) private {
        address p = g.player;
        for (uint8 m = 0; m < ARMIES; ++m) {
            _own(g.mine[m].r, p);
            _own(g.mine[m].c, p);
            _own(g.mine[m].s, p);
        }
        _own(g.hqR, p);
        _own(g.hqC, p);
        for (uint8 i = 0; i < FOES; ++i) {
            FHE.allowThis(g.foes[i].r);
            FHE.allowThis(g.foes[i].c);
            FHE.allowThis(g.foes[i].s);
            _own(g.viewR[i], p);
            _own(g.viewC[i], p);
            _own(g.intel[i], p);
            _own(g.intelTurn[i], p);
        }
        for (uint8 w = 0; w < 2; ++w) {
            FHE.allowThis(g.foeHqR[w]);
            FHE.allowThis(g.foeHqC[w]);
            FHE.allowThis(g.aggression[w]);
            FHE.allowThis(g.down[w]);
            FHE.makePubliclyDecryptable(g.down[w]);
        }
        FHE.allowThis(g.lost);
        FHE.makePubliclyDecryptable(g.lost);
    }

    function _own(euint8 v, address p) private {
        FHE.allowThis(v);
        FHE.allow(v, p);
    }
}
