import {Chess} from './vendor/chess.mjs';

const completedResults = new Set(['1-0', '0-1', '1/2-1/2']);

export function parseGame(pgn) {
  if (pgn.length > 256_000) throw new Error('Выберите PGN одной партии размером до 256 КБ.');
  const cleaned = pgn.trim().replace(/^\uFEFF/, '').replace(/^%.*$/gm, '');
  const outsideComments = cleaned.replace(/\{[^}]*\}|;[^\r\n]*/g, '');
  if ((outsideComments.match(/^\s*\[Event\s/gm) || []).length > 1) {
    throw new Error('В файле несколько партий. Выберите PGN одной партии.');
  }
  const game = new Chess();
  try {
    game.loadPgn(cleaned);
  } catch {
    throw new Error('Не удалось прочитать PGN. Проверьте, что запись содержит одну стандартную шахматную партию.');
  }
  const headers = game.getHeaders();
  if (headers.Variant && !/^(standard|chess|normal)$/i.test(headers.Variant)) {
    throw new Error('Поддерживаются только стандартные шахматы.');
  }
  if (!completedResults.has(headers.Result)) {
    throw new Error('В PGN нет результата. Выберите завершённую партию.');
  }
  const moves = game.history({verbose: true});
  if (!moves.length) throw new Error('В PGN нет ходов.');
  return {headers, moves};
}

function replayNotation(notation) {
  if (!Array.isArray(notation) || !notation.length || notation.length > 16_384) {
    throw new Error('Не удалось прочитать список ходов партии.');
  }
  const board = new Chess();
  return notation.map((san, index) => {
    try {
      if (typeof san !== 'string' || san.length > 12) throw new Error();
      return board.move(san, {strict: true});
    } catch {
      const number = Math.floor(index / 2) + 1;
      throw new Error(`Не удалось прочитать ход ${number}${index % 2 ? '…' : '.'} в списке Chess.com.`);
    }
  });
}

export function parsePageGame({result, notation}) {
  if (!completedResults.has(result)) throw new Error('На странице ещё нет результата завершённой партии.');
  return {headers: {Result: result}, moves: replayNotation(notation)};
}

export function parseVariation(notation, placement) {
  const moves = replayNotation(notation);
  const board = new Chess(moves.at(-1).after);
  const actualPlacement = board.board().flat().filter(Boolean).map(({square, color, type}) =>
    `${square.charCodeAt(0) - 96}${square[1]}${color}${type}`).sort().join(' ');
  if (actualPlacement !== placement) throw new Error('Позиция варианта не совпадает с доской.');
  return {moves};
}

class Engine {
  constructor() {
    const script = new URL('./vendor/stockfish-19-lite-single.js', import.meta.url);
    const wasm = new URL('./vendor/stockfish-19-lite-single.wasm', import.meta.url);
    script.hash = encodeURIComponent(wasm.href);
    this.worker = new Worker(script);
    this.worker.onmessage = ({data}) => {
      for (const line of String(data).split(/\r?\n/)) {
        const pending = this.pending;
        if (!pending) continue;
        try {
          const result = pending.receive(line.trim());
          if (result !== undefined) this.settle(pending.resolve, result);
        } catch (error) {
          this.settle(pending.reject, error);
        }
      }
    };
    this.worker.onerror = event => {
      event.preventDefault();
      this.abort(new Error('Не удалось запустить Stockfish.'));
    };
  }

  settle(callback, value) {
    clearTimeout(this.pending.timer);
    this.pending = null;
    callback(value);
  }

  request(commands, receive) {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.pending = {
        receive, resolve, reject,
        timer: setTimeout(() => this.abort(new Error('Stockfish не ответил. Повторите анализ.')), 45_000)
      };
      for (const command of commands) this.worker.postMessage(command);
    });
  }

  async ready() {
    await this.request(['uci'], line => line === 'uciok' ? true : undefined);
    await this.request(['setoption name Hash value 16', 'isready'], line => line === 'readyok' ? true : undefined);
  }

  search(position, nodes, onlyMove = '') {
    let score;
    let variation = [];
    const limit = onlyMove ? `nodes ${nodes} searchmoves ${onlyMove}` : `nodes ${nodes}`;
    return this.request([position, `go ${limit}`], line => {
      if (line.startsWith('info ')) {
        const match = /\bscore (cp|mate) (-?\d+)/.exec(line);
        if (match && !/\b(?:upperbound|lowerbound)\b/.test(line)) {
          score = {type: match[1], value: Number(match[2])};
          variation = line.split(' pv ')[1]?.trim().split(' ') || [];
        }
      }
      const best = /^bestmove (\S+)/.exec(line);
      if (!best) return;
      if (!score) throw new Error('Stockfish не прислал оценку позиции.');
      return {score, best: best[1], variation};
    });
  }

  abort(error) {
    this.failure = error;
    this.worker.terminate();
    if (this.pending) this.settle(this.pending.reject, error);
  }
}

export function numeric(score) {
  if (score.type === 'cp') return score.value;
  return Math.sign(score.value || -1) * (10_000 - Math.abs(score.value));
}

function winChance(score) {
  if (score.type === 'mate') return score.value > 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-0.00368208 * score.value));
}

// Both scores are from the moving side's perspective at the same root position.
export function winChanceLoss(best, played) {
  return Math.max(0, winChance(best) - winChance(played));
}

export function classifyLoss(chanceLoss) {
  if (chanceLoss >= 18) return 'blunder';
  if (chanceLoss >= 10) return 'mistake';
  if (chanceLoss >= 5) return 'inaccuracy';
  if (chanceLoss <= 1.5) return 'excellent';
  return 'good';
}

function sanLine(fen, moves) {
  const board = new Chess(fen);
  return moves.slice(0, 9).map((move, index) => {
    const turn = board.turn();
    const number = board.moveNumber();
    const {san} = board.move({from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4]});
    if (turn === 'w') return `${number}. ${san}`;
    return `${index === 0 ? `${number}… ` : ''}${san}`;
  }).join(' ');
}

export async function analyzeGame(game, {signal, onMove, nodes = 25_000, classifyMove, lastMoveOnly = false}) {
  const engine = new Engine();
  const abort = () => engine.abort(new DOMException('Анализ остановлен', 'AbortError'));
  signal.addEventListener('abort', abort, {once: true});
  if (signal.aborted) abort();
  try {
    await engine.ready();
    const {moves} = game;
    const start = lastMoveOnly ? moves.length - 1 : 0;
    const toUci = move => move.from + move.to + (move.promotion || '');
    const playedMoves = moves.slice(0, start).map(toUci);
    for (const move of moves.slice(start)) {
      const uci = toUci(move);
      const sequence = playedMoves.length ? ` moves ${playedMoves.join(' ')}` : '';
      const position = `position fen ${moves[0].before}${sequence}`;
      const best = await engine.search(position, nodes);
      const played = best.best === uci ? best : await engine.search(position, nodes, uci);
      const loss = Math.max(0, numeric(best.score) - numeric(played.score));
      const chanceLoss = winChanceLoss(best.score, played.score);
      const playedWinChance = winChance(played.score);
      let alternatives;
      const alternativeMoves = () => alternatives ??= new Chess(move.before).moves({verbose: true})
        .map(candidate => candidate.from + candidate.to + (candidate.promotion || ''))
        .filter(candidate => candidate !== best.best);
      let alternative;
      const otherChoice = () => {
        if (!alternative) {
          const options = alternativeMoves();
          alternative = options.length ? engine.search(position, nodes, options.join(' ')) : Promise.resolve(null);
        }
        return alternative;
      };
      const kind = classifyMove
        ? await classifyMove({move, best, played, loss, uci, playedMoves, otherChoice,
          onlyLegalMove: () => alternativeMoves().length === 0})
        : classifyLoss(chanceLoss);
      onMove({move, best, played, loss, chanceLoss, playedWinChance, kind,
        recommendation: sanLine(move.before, [best.best]),
        continuation: sanLine(move.before, best.variation.length ? best.variation : [best.best])});
      playedMoves.push(uci);
    }
  } finally {
    signal.removeEventListener('abort', abort);
    engine.worker.terminate();
  }
}
