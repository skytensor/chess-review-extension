import {analyzeGame, parseGame, parsePageGame, parseVariation} from './analysis.mjs';
import {createClassifier, loadOpeningBook} from './move-classification.mjs';

const jobs = new Map();
const variants = new Map();
const completedGames = new Map();
let openingBook;

async function newClassifier() {
  openingBook ||= loadOpeningBook().catch(error => { openingBook = undefined; throw error; });
  return createClassifier(await openingBook);
}

async function analyzeVariant(message) {
  const {tabId, path, id} = message;
  if (!path || completedGames.get(tabId) !== path) return {skipped: true};
  const game = parseVariation(message.notation, message.placement);
  variants.get(tabId)?.controller.abort();
  const controller = new AbortController();
  variants.set(tabId, {id, controller});
  try {
    const classifyMove = await newClassifier();
    let entry;
    await analyzeGame(game, {
      signal: controller.signal,
      classifyMove,
      lastMoveOnly: true,
      onMove: value => { entry = value; }
    });
    return {entry};
  } catch (error) {
    if (error.name === 'AbortError') return {skipped: true};
    throw error;
  } finally {
    if (variants.get(tabId)?.id === id) variants.delete(tabId);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'engine' || sender.id !== chrome.runtime.id || sender.tab) return;
  const {tabId, id} = message;
  const job = jobs.get(tabId);
  if (message.type === 'variant') {
    analyzeVariant(message).then(respond, error => respond({error: error.message}));
    return true;
  }
  if (message.type === 'variant-stop' || message.type === 'forget') {
    const variant = variants.get(tabId);
    if (variant && (message.type === 'forget' || variant.id === id)) variant.controller.abort();
    if (message.type === 'forget') {
      completedGames.delete(tabId);
      job?.controller.abort();
    }
    respond({ok: true});
    return;
  }
  if (message.type === 'stop') {
    if (job?.id === id) job.controller.abort();
    respond({ok: true});
    return;
  }
  if (message.type !== 'start') return;
  try {
    const game = message.pageGame
      ? parsePageGame(message.pageGame)
      : parseGame(typeof message.pgn === 'string' ? message.pgn : '');
    if (completedGames.get(tabId) !== message.path) variants.get(tabId)?.controller.abort();
    completedGames.set(tabId, message.path);
    const controller = new AbortController();
    job?.controller.abort();
    jobs.set(tabId, {id, controller});
    const send = (type, payload = {}) => {
      if (jobs.get(tabId)?.id !== id) return;
      void chrome.runtime.sendMessage({target: 'inline-report', type, tabId, id, ...payload}).catch(() => {});
    };
    respond({ok: true, headers: game.headers, moves: game.moves});
    void (async () => {
      try {
        const classifyMove = await newClassifier();
        let index = 0;
        await analyzeGame(game, {
          signal: controller.signal,
          nodes: message.nodes === 100000 ? 100000 : 25000,
          classifyMove,
          onMove: entry => send('move', {entry, index: index++})
        });
        send('complete');
      } catch (error) {
        if (error.name === 'AbortError') send('stopped');
        else send('failure', {error: error.message});
      } finally {
        if (jobs.get(tabId)?.id === id) jobs.delete(tabId);
      }
    })();
  } catch (error) {
    respond({error: error.message});
  }
});
