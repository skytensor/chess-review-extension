import {Chess} from './vendor/chess.mjs';
import {numeric} from './analysis.mjs';

const initial = new Chess().fen();
const material = {p: 1, n: 3, b: 3, r: 5, q: 9, k: 0};

function materialBalance(board, color) {
  return board.board().flat().reduce((value, piece) => piece
    ? value + material[piece.type] * (piece.color === color ? 1 : -1) : value, 0);
}

function sacrificesPiece(move, variation) {
  if (variation.length < 3) return false;
  const board = new Chess(move.before);
  const before = materialBalance(board, move.color);
  for (const [index, uci] of variation.slice(0, 3).entries()) {
    const played = board.move({from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4]});
    if (index === 1 && (!played.captured || material[played.captured] < 3)) return false;
  }
  return before - materialBalance(board, move.color) >= 2;
}

export function createClassifier(openings) {
  let inBook = true;
  return async ({move, best, played, loss, uci, playedMoves, otherChoice, onlyLegalMove}) => {
    inBook = inBook && (playedMoves.length || move.before === initial) &&
      openings.has([...playedMoves, uci].join(' '));
    if (inBook) return 'book';

    const bestScore = numeric(best.score);
    const playedScore = numeric(played.score);
    const isBest = best.best === uci;
    if (isBest && onlyLegalMove?.()) return 'forced';
    if ((isBest || loss <= 15) && playedScore >= -25 && played.variation[0] === uci &&
        sacrificesPiece(move, played.variation)) {
      const alternative = isBest ? await otherChoice() : best;
      if (alternative && numeric(alternative.score) < 200) return 'brilliant';
    }
    if (isBest) {
      // Only consider critical positions where the top choice can save a draw or secure a win.
      if (bestScore >= -50) {
        const alternative = await otherChoice();
        if (alternative) {
          const next = numeric(alternative.score);
          if (bestScore - next >= 120 && ((bestScore >= 150 && next <= 50) || next <= -150)) return 'great';
        }
      }
      return 'best';
    }
    if (loss >= 100 && bestScore >= 150 && playedScore >= -50 && playedScore <= 50) return 'miss';
    if (loss >= 200) return 'blunder';
    if (loss >= 100) return 'mistake';
    if (loss >= 50) return 'inaccuracy';
    if (loss <= 15) return 'excellent';
    return 'good';
  };
}

export async function loadOpeningBook() {
  const response = await fetch(new URL('./vendor/lichess-opening-prefixes.json', import.meta.url));
  if (!response.ok) throw new Error('Не удалось загрузить справочник дебютов.');
  return new Set(await response.json());
}
