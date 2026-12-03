const analysisPath = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?analysis\/(game\/(?:live|daily)\/\d+)(?:\/(?:analysis|review))?\/?$/i;
const publicGamePath = /^(\/(?:[a-z]{2}(?:-[a-z]{2})?)|)\/(game\/(?:live|daily)\/\d+)\/?$/i;
const chessHost = /^https:\/\/(?:www\.)?chess\.com\//i;
const offscreenUrl = chrome.runtime.getURL('offscreen.html');
let creatingOffscreen;
let iconFiles;
const iconKinds = ['book', 'brilliant', 'great', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder', 'forced'];
const drawingAttributes = new Set(['d', 'fill', 'opacity', 'isolation', 'fill-rule', 'clip-rule', 'transform',
  'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'fill-opacity',
  'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points']);

function parseDrawing(svg) {
  const drawing = [];
  const layers = [drawing];
  for (const [, close, tag, raw, selfClosing] of svg.matchAll(/<(\/?)(g|path|circle|rect|polygon|polyline|line)\b([^>]*?)(\/?)>/g)) {
    if (close) { layers.pop(); continue; }
    const attributes = Object.fromEntries([...raw.matchAll(/([\w-]+)="([^"]*)"/g)]
      .filter(([, name]) => drawingAttributes.has(name))
      .map(([, name, value]) => [name, value]));
    const children = [];
    layers.at(-1).push({tag, attributes, children});
    if (!selfClosing) layers.push(children);
  }
  if (!drawing.length || layers.length !== 1) throw new Error('Не удалось прочитать векторный значок.');
  return drawing;
}

async function getIcons() {
  const pairs = await Promise.all(iconKinds.map(async kind => {
    const response = await fetch(chrome.runtime.getURL(`move-icons/${kind}.svg`));
    if (!response.ok) throw new Error('Значки расширения не загрузились.');
    return [kind, parseDrawing(await response.text())];
  }));
  return Object.fromEntries(pairs);
}

async function openReport(tab) {
  const source = tab.url || '';
  const url = chessHost.test(source) ? new URL(source) : undefined;
  const publicGame = url?.pathname.match(publicGamePath);
  if (publicGame && tab.id !== undefined) {
    url.pathname = `${publicGame[1]}/analysis/${publicGame[2]}/analysis`;
    url.search = '';
    url.hash = '';
    await chrome.tabs.update(tab.id, {url: url.href});
    return;
  }
  if (!url || !analysisPath.test(url.pathname)) {
    await chrome.action.setTitle({tabId: tab.id, title: 'Откройте страницу анализа завершённой партии Chess.com'});
    return;
  }
  try {
    const result = await chrome.tabs.sendMessage(tab.id, {type: 'show-inline-report'});
    if (result?.opened) {
      await chrome.action.setBadgeText({tabId: tab.id, text: ''});
      await chrome.action.setTitle({tabId: tab.id, title: 'Показать разбор партии'});
      return;
    }
  } catch {
    // An already-open page may need a reload after installation.
  }
  await chrome.action.setBadgeText({tabId: tab.id, text: '↻'});
  await chrome.action.setTitle({tabId: tab.id, title: 'Обновите страницу анализа Chess.com'});
}

chrome.action.onClicked.addListener(tab => void openReport(tab).catch(console.error));

async function prepareEngine() {
  const existing = await chrome.runtime.getContexts({contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [offscreenUrl]});
  if (existing.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Run the bundled Stockfish WebAssembly worker for completed games.'
    }).finally(() => { creatingOffscreen = undefined; });
  }
  await creatingOffscreen;
}

async function getArchive(month, username, path) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !/^[a-z0-9_-]{1,40}$/.test(username) ||
      !/^game\/(?:live|daily)\/\d+$/.test(path)) throw new Error('Проверьте имя игрока и месяц.');
  const endpoint = `https://api.chess.com/pub/player/${username}/games/${month.replace('-', '/')}`;
  const response = await fetch(endpoint, {credentials: 'omit', signal: AbortSignal.timeout(15_000)});
  if (!response.ok) throw new Error('Архив Chess.com сейчас недоступен.');
  const {games} = await response.json();
  const match = games.find(game => game.rules === 'chess' && typeof game.pgn === 'string' && chessHost.test(game.url) &&
    new URL(game.url).pathname.replace(/\/$/, '') === '/' + path);
  if (!match) throw new Error('Партия не найдена в открытом архиве.');
  return match.pgn;
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || sender.id !== chrome.runtime.id) return;
  if (message.target === 'engine') return;
  if (sender.url === offscreenUrl && !sender.tab && message.target === 'inline-report') {
    chrome.tabs.sendMessage(message.tabId, message, {frameId: 0}).catch(() => {
      if (message.type === 'move') {
        void chrome.runtime.sendMessage({target: 'engine', type: 'stop', tabId: message.tabId, id: message.id}).catch(() => {});
      }
    });
    return;
  }
  if (!sender.tab || sender.frameId !== 0 || !chessHost.test(sender.url || '')) return;
  const path = new URL(sender.url).pathname.match(analysisPath)?.[1]?.toLowerCase();
  if (!path && !['inline-stop', 'inline-variant-stop'].includes(message.type)) return;
  const tabId = sender.tab.id;
  let request;
  if (message.type === 'inline-icons') {
    iconFiles ||= getIcons().catch(error => { iconFiles = undefined; throw error; });
    request = iconFiles.then(icons => ({icons}));
  } else if (message.type === 'inline-archive') {
    request = getArchive(message.month, message.username, path).then(pgn => ({pgn}));
  } else if (message.type === 'inline-start') {
    request = prepareEngine().then(() => chrome.runtime.sendMessage({
      target: 'engine', type: 'start', tabId, path, id: message.id, pgn: message.pgn, pageGame: message.pageGame, nodes: message.nodes
    }));
  } else if (message.type === 'inline-stop') {
    request = chrome.runtime.sendMessage({target: 'engine', type: 'stop', tabId, id: message.id});
  } else if (message.type === 'inline-variant') {
    request = chrome.runtime.sendMessage({
      target: 'engine', type: 'variant', tabId, path, id: message.id,
      notation: message.notation, placement: message.placement
    });
  } else if (message.type === 'inline-variant-stop') {
    request = chrome.runtime.sendMessage({target: 'engine', type: 'variant-stop', tabId, id: message.id});
  }
  if (!request) return;
  request.then(respond, error => respond({error: error.message || 'Запрос не удалось выполнить.'}));
  return true;
});

chrome.tabs.onRemoved?.addListener(tabId => {
  void chrome.runtime.sendMessage({target: 'engine', type: 'forget', tabId}).catch(() => {});
});
