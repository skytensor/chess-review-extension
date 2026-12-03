(() => {
  const route = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?analysis\/(game\/(?:live|daily)\/\d+)(?:\/(?:analysis|review))?\/?$/i;
  const labels = {
    book: 'Теоретический ход', brilliant: 'Блестящий ход', great: 'Сильный ход',
    best: 'Лучший ход', excellent: 'Отличный ход', good: 'Хороший ход',
    inaccuracy: 'Неточность', mistake: 'Ошибка', miss: 'Упущенная возможность', blunder: 'Грубая ошибка',
    forced: 'Вынужденный ход'
  };
  const boardSelector = '#board-analysis-board, #board-layout-chessboard > wc-chess-board';
  const listSelector = 'wc-move-list';
  const moveSelector = '.main-line-ply[data-node^="0-"]';
  const existingIcons = [...Object.keys(labels), 'Brilliant', 'great_find', 'missed_win'].map(kind => `svg g[id="${kind}"]`).join(', ') +
    ', .node-annotation-icon, .move-classification-icon, .classification-icon';
  const files = 'abcdefgh';
  const startingPosition = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';
  const svgNamespace = 'http://www.w3.org/2000/svg';
  let mounted;
  let variantSession;

  async function request(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result) throw new Error('Обновите вкладку Chess.com и повторите попытку.');
    if (result.error) throw new Error(result.error);
    return result;
  }

  function add(parent, tag, text, cls) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (cls) element.className = cls;
    parent.append(element);
    return element;
  }

  function gameId() {
    return location.pathname.match(route)?.[1]?.toLowerCase();
  }

  function moveIndex(node) {
    const m = /^0-(\d+)$/.exec(node.dataset.node || '');
    return m ? Number(m[1]) : -1;
  }

  const figurines = {
    '♔': 'K', '♚': 'K', '♕': 'Q', '♛': 'Q', '♖': 'R', '♜': 'R',
    '♗': 'B', '♝': 'B', '♘': 'N', '♞': 'N', '♙': '', '♟': '',
    'Кр': 'K', 'КР': 'K', 'К': 'N', 'Ф': 'Q', 'Л': 'R', 'С': 'B'
  };
  const sanPattern = /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;

  function normalizeSan(text) {
    if (!text) return '';
    const value = text.normalize('NFKC')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE0E\uFE0F]/g, '')
      .replace(/^\s*\d+\s*(?:\.{1,3}|…)\s*/, '')
      .replace(/(?:\$\d+|[!?\s])/g, '')
      .replace(/(?:Кр|КР|[КФЛС♔♚♕♛♖♜♗♝♘♞♙♟])/g, mark => figurines[mark])
      .replace(/[×:]/g, 'x')
      .replace(/[−–—]/g, '-')
      .replace(/[0o]/g, 'O')
      .replace(/([a-h][18])([QRBN])(?=[+#]?$)/, '$1=$2')
      .replace(/\+\+$/, '#');
    return sanPattern.test(value) ? value : '';
  }

  function sanKey(san) {
    return san.replace(/[+#]$/, '');
  }

  function sanFrom(node) {
    const name = node.querySelector('.node-highlight-content') || node;
    const figurine = name.getAttribute('data-figurine') ||
      name.querySelector('[data-figurine]')?.getAttribute('data-figurine') || '';
    const text = name.textContent;
    const glyph = figurines[figurine] ?? (/^[kqrbn]$/i.test(figurine) ? figurine.toUpperCase() : '');
    const notation = normalizeSan(node.getAttribute('data-san')) ||
      normalizeSan(name.getAttribute('data-san')) || normalizeSan(name.getAttribute('data-notation'));
    if (notation) return notation;
    const plain = normalizeSan(text);
    if (glyph && !/^[KQRBN]/.test(plain) && !plain.startsWith('O-')) return normalizeSan(glyph + text) || plain;
    return plain;
  }

  function mainlineNodes(list) {
    return [...list.querySelectorAll(moveSelector)].filter(node => !node.closest('[hidden], [aria-hidden="true"]'));
  }

  function mainline(list) {
    const sequence = new Map();
    for (const node of mainlineNodes(list)) {
      const index = moveIndex(node);
      if (index < 0 || !Number.isSafeInteger(index)) continue;
      const san = sanFrom(node);
      const previous = sequence.get(index);
      if (previous && san && sanKey(previous) !== sanKey(san)) {
        throw new Error('Не удалось отличить ходы партии от вариантов на странице.');
      }
      if (!sequence.has(index) || san) sequence.set(index, san);
    }
    return [...sequence.entries()].sort(([left], [right]) => left - right);
  }

  function completedResult(list) {
    const valid = /^(?:1-0|0-1|1\/2-1\/2)$/;
    const tidy = value => value?.textContent.replaceAll('½', '1/2').replace(/[\s\u200E\u200F]/g, '')
      .replace(/[−–—:]/g, '-') || '';
    const footer = tidy(list.querySelector('.result-row .game-result'));
    const scope = list.closest('.analysis-view-component, .analysis-view-scrollable') || list.parentElement;
    const header = tidy(scope?.querySelector('.analysis-game-title-result'));
    if ((footer && !valid.test(footer)) || (footer && header && footer !== header)) return '';
    return valid.test(footer || header) ? footer || header : '';
  }

  function readPageGame(list) {
    const result = completedResult(list);
    if (!result) throw new Error('Chess.com ещё не показывает результат завершённой партии.');
    const line = mainline(list);
    if (!line.length || line.some(([index, san], offset) => index !== offset || !san)) {
      throw new Error('На странице пока не удалось прочитать все ходы партии.');
    }
    return {result, notation: line.map(([, san]) => san)};
  }

  function positionFromBoard(board) {
    const pieces = [...board.children].flatMap(element => {
      if (!element.classList.contains('piece') || element.classList.contains('ghost')) return [];
      let type;
      let square;
      for (const cls of element.classList) {
        if (/^[wb][prnbqk]$/.test(cls)) type = cls;
        if (/^square-[1-8]{2}$/.test(cls)) square = cls.slice(-2);
      }
      return type && square ? [square + type] : [];
    });
    return pieces.sort().join(' ');
  }

  function positionFromFen(fen) {
    const pieces = [];
    const ranks = fen.split(' ')[0].split('/');
    ranks.forEach((rank, y) => {
      let x = 1;
      for (const symbol of rank) {
        if (/\d/.test(symbol)) x += Number(symbol);
        else {
          const color = symbol === symbol.toUpperCase() ? 'w' : 'b';
          pieces.push('' + x++ + (8 - y) + color + symbol.toLowerCase());
        }
      }
    });
    return pieces.sort().join(' ');
  }

  function nativeIcon(parent) {
    return [...parent.querySelectorAll(existingIcons)].some(icon => !icon.closest('.sf-move-icon') &&
      !icon.closest('[hidden], [aria-hidden="true"].hidden') && icon.getClientRects().length > 0);
  }

  function monthValue(date) {
    return date.toISOString().slice(0, 7);
  }

  function addDrawing(parent, drawing) {
    for (const {tag, attributes, children} of drawing) {
      const node = document.createElementNS(svgNamespace, tag);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
      parent.append(node);
      if (children.length) addDrawing(node, children);
    }
  }

  function variantPositions(list, mainMoves) {
    const lines = new Map();
    const nodes = [];
    for (const node of list.querySelectorAll('.variation-line .node[data-node]')) {
      const id = /^([1-9]\d*)-(\d+)$/.exec(node.dataset.node);
      if (!id || node.closest('[hidden], [aria-hidden="true"]')) continue;
      const index = Number(id[2]);
      if (!Number.isSafeInteger(index) || index > 16_384) continue;
      if (!lines.has(id[1])) lines.set(id[1], new Map());
      const line = lines.get(id[1]);
      line.set(index, node);
      nodes.push({node, line, index});
    }

    const origins = new Map();
    function origin(line) {
      const first = line.get(0);
      const inline = first?.closest('.inline-move');
      const number = inline && [...inline.children].find(child => child.classList.contains('move-number'));
      const match = /^\s*(\d+)\s*([.．]{1,3}|…)/.exec(number?.textContent || '');
      const count = Number(match?.[1]);
      if (!Number.isSafeInteger(count) || count < 1) return undefined;
      const black = first.classList.contains('black-move') ||
        (!first.classList.contains('white-move') && (match[2].length > 1 || match[2] === '…'));
      return (count - 1) * 2 + Number(black);
    }

    function history(line, count) {
      const start = origin(line);
      if (start === undefined || count < 0 || start + count > 16_384) return;
      if (!origins.has(line)) {
        origins.set(line, undefined);
        const parent = line.get(0)?.closest('.variation-line')?.parentElement?.closest('.variation-line');
        if (!parent) {
          if (start <= mainMoves.length) origins.set(line, mainMoves.slice(0, start).map(move => move.san));
        } else {
          const ancestor = nodes.find(candidate => candidate.node.closest('.variation-line') === parent)?.line;
          const ancestorStart = ancestor && origin(ancestor);
          if (ancestorStart !== undefined && ancestor !== line && start >= ancestorStart) {
            origins.set(line, history(ancestor, start - ancestorStart));
          }
        }
      }
      const prefix = origins.get(line);
      if (!prefix) return;
      const result = [...prefix];
      for (let index = 0; index < count; index++) {
        const node = line.get(index);
        const san = node && sanFrom(node);
        if (!san) return;
        result.push(san);
      }
      return result;
    }

    const positions = nodes.map(({node, line, index}) => ({node, notation: history(line, index + 1)}));
    const continued = mainlineNodes(list).filter(node => moveIndex(node) >= mainMoves.length)
      .sort((left, right) => moveIndex(left) - moveIndex(right));
    if (continued.length) {
      const notation = mainMoves.map(move => move.san);
      for (const node of continued) {
        const index = moveIndex(node);
        if (index < notation.length) continue;
        const san = sanFrom(node);
        if (index !== notation.length || !san) break;
        notation.push(san);
        positions.push({node, notation: [...notation]});
      }
    }
    return positions;
  }

  const signedScore = new Intl.NumberFormat('ru', {
    signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2
  });

  function variantTitle(entry) {
    const {type, value} = entry.played.score;
    const whiteScore = entry.move.color === 'b' ? -value : value;
    const score = type === 'mate' ? `мат в ${Math.abs(value)} (${whiteScore > 0 ? 'белые' : 'чёрные'})` :
      `${signedScore.format(whiteScore / 100)} за белых`;
    return `${labels[entry.kind]} · ${score}`;
  }

  function mount(path, board, list, session) {
    let moves = session.finished ? session.mainline : [];
    let entries = session.finished ? session.mainEntries : new Map();
    let activeJob;
    let lookup;
    let lastEvent;
    let icons = session.icons;
    let frame;
    let badge;
    let disposed = false;
    let variantJob;
    let lastVariantAttempt;
    let attempted = Boolean(session.finished);
    let initialSnapshot;
    let status = '';
    let failed = false;
    const markers = new Map();
    const placement = new Map();
    const variantEntries = session.entries;

    function selectMain(index) {
      const move = moves[index];
      if (!move) return;
      mainlineNodes(list).find(node => moveIndex(node) === index && sanKey(sanFrom(node)) === sanKey(move.san))?.click();
    }

    const controlsAnchor = list.closest('.analysis-view-scrollable') || list;
    const sidebar = list.closest('.analysis-view-component');
    const report = globalThis.createSfGameReport({
      add, labels, makeIcon, onSelect: selectMain, onClose: () => setReportOpen(false, true),
      onRetry: () => { attempted = false; failed = false; initialSnapshot = undefined; checkAuto(); }
    });
    const switchRow = document.createElement('div');
    switchRow.className = 'sf-report-switch';
    switchRow.hidden = true;
    const openReport = add(switchRow, 'button', 'Локальный разбор', 'sf-report-open');
    openReport.type = 'button';
    openReport.addEventListener('click', () => setReportOpen(true, true));
    controlsAnchor.before(switchRow);
    if (sidebar) {
      sidebar.classList.add('sf-report-host');
      sidebar.append(report.root);
    } else {
      controlsAnchor.before(report.root);
    }

    function setReportOpen(open, focus = false) {
      session.reportOpen = open;
      report.root.hidden = !open;
      sidebar?.classList.toggle('sf-report-showing', open);
      switchRow.hidden = open;
      if (focus) (open ? report.close : openReport).focus({preventScroll: true});
      if (open) schedule();
    }

    function players() {
      const scope = list.closest('.analysis-view-scrollable') || list.parentElement;
      const taglines = [...(scope?.querySelectorAll('.analysis-game-title-tagline') || [])];
      const ratingFrom = value => /^\d{1,5}$/.test(String(value ?? '')) ? Number(value) : undefined;
      return ['White', 'Black'].map((side, index) => {
        const tagline = taglines[index];
        const text = tagline?.textContent.trim() || '';
        const parsed = /^(?:[-–—]\s*)?([\w-]+)(?:\s*\((\d{1,5})\))?/.exec(text);
        const profileLink = tagline?.querySelector('a[href*="/member/"]');
        const username = /\/member\/([\w-]+)\/?(?:[?#]|$)/i.exec(profileLink?.getAttribute('href') || '')?.[1];
        const displayedRating = /\((\d{1,5})\)/.exec(text)?.[1];
        const name = session.headers?.[side];
        return {name: name && name !== '?' ? name : tagline?.getAttribute('username') || username || parsed?.[1],
          rating: ratingFrom(session.headers?.[side + 'Elo']) ?? ratingFrom(tagline?.getAttribute('rating')) ?? ratingFrom(displayedRating)};
      });
    }

    function refreshReport() {
      if (!attempted && !session.finished) return;
      if (session.reportOpen === undefined) setReportOpen(true);
      else if (report.root.hidden === session.reportOpen || switchRow.hidden !== session.reportOpen) {
        setReportOpen(session.reportOpen);
      }
      const selected = mainlineNodes(list).find(selectedMove);
      report.update({entries, total: moves.length, players: players(), status, failed,
        finished: Boolean(session.finished), activeIndex: selected ? moveIndex(selected) : -1});
    }

    const layer = document.createElement('span');
    layer.className = 'sf-move-layer';
    board.append(layer);

    function setStatus(text) { status = text; schedule(); }

    function cancel() {
      lookup = undefined;
      const id = activeJob;
      activeJob = undefined;
      if (id) void request({type: 'inline-stop', id}).catch(() => {});
    }

    function fail(message) {
      failed = true;
      setStatus(message);
    }

    function checkAuto() {
      if (attempted || disposed) return;
      const count = mainlineNodes(list).length;
      const result = completedResult(list);
      const footer = list.querySelector('.result-row .game-result')?.textContent.trim();
      if (!count || (!result && (footer === '*' || !archivePlayer()))) return;
      if (initialSnapshot !== count) {
        initialSnapshot = count;
        return;
      }
      attempted = true;
      void autoStart();
    }

    function archivePlayer() {
      const titleName = /^([A-Za-z0-9_-]{1,40})\s+vs\.?\s/i.exec(document.title)?.[1];
      const name = players()[0].name || titleName;
      return /^[\w-]{1,40}$/.test(name || '') ? name : undefined;
    }

    function archiveMonths() {
      const scope = list.closest('.analysis-view-component') || list.parentElement;
      const date = scope?.querySelector('time[datetime]')?.getAttribute('datetime') ||
        document.querySelector('meta[property="article:published_time"]')?.content;
      const listedMonth = /^(\d{4}-\d{2})-\d{2}/.exec(date || '')?.[1];
      const today = new Date();
      const previous = new Date(today.getTime());
      previous.setUTCDate(1);
      previous.setUTCMonth(previous.getUTCMonth() - 1);
      return [...new Set([listedMonth, monthValue(today), monthValue(previous)].filter(Boolean))];
    }

    async function autoStart() {
      let reason;
      try {
        reason = await analyze({pageGame: readPageGame(list)});
        if (!reason) return;
      } catch (error) {
        reason = error;
      }
      if (disposed) return;
      const name = archivePlayer();
      if (!name) { fail(reason.message); return; }
      await findGame(name, archiveMonths());
    }

    async function findGame(name, months) {
      const attempt = {};
      lookup = attempt;
      setStatus('Ищу запись партии в открытом архиве…');
      for (const month of months) {
        const response = await request({type: 'inline-archive', month, username: name.toLowerCase()})
          .catch(() => undefined);
        if (lookup !== attempt || disposed) return;
        if (!response?.pgn) continue;
        lookup = undefined;
        const error = await analyze({pgn: response.pgn});
        if (error && !disposed) fail(error.message);
        return;
      }
      lookup = undefined;
      fail('Не удалось прочитать запись партии.');
    }

    async function loadIcons() {
      const {icons} = await request({type: 'inline-icons'});
      return icons;
    }

    function makeIcon(kind, title = labels[kind]) {
      const element = document.createElement('span');
      element.className = 'sf-move-icon';
      element.dataset.sfKind = kind;
      element.setAttribute('role', 'img');
      element.setAttribute('aria-label', title);
      element.title = title;
      const svg = document.createElementNS(svgNamespace, 'svg');
      svg.setAttribute('viewBox', '0 0 18 19');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      addDrawing(svg, icons[kind]);
      element.append(svg);
      return element;
    }

    async function analyze({pgn, pageGame}) {
      if (activeJob || lookup || disposed) return;
      const id = crypto.randomUUID();
      activeJob = id;
      lastEvent = undefined;
      moves = [];
      entries = new Map();
      placement.clear();
      setStatus('Анализирует Stockfish 19…');
      try {
        icons ||= await loadIcons();
        session.icons = icons;
        if (activeJob !== id) return;
        const response = await request({type: 'inline-start', id, pgn, pageGame});
        if (activeJob !== id) {
          void request({type: 'inline-stop', id}).catch(() => {});
          return;
        }
        if (!Array.isArray(response.moves) ||
            response.moves[0]?.before.split(' ').slice(0, 4).join(' ') !== startingPosition) {
          throw new Error('Поддерживаются партии со стандартной начальной позицией.');
        }
        moves = response.moves;
        session.mainline = moves;
        session.headers = response.headers;
        lastVariantAttempt = undefined;
        schedule();
        if (lastEvent) receive(lastEvent);
      } catch (error) {
        if (activeJob !== id) return;
        cancel();
        entries.clear();
        schedule();
        return error;
      }
    }

    function receive(message) {
      if (message?.target !== 'inline-report' || !activeJob || message.id !== activeJob) return;
      const {type, entry} = message;
      if (type === 'move') {
        if (Number.isInteger(message.index) && labels[entry?.kind]) entries.set(message.index, entry);
        schedule();
        return;
      }
      if (!moves.length) { lastEvent = message; return; }
      activeJob = undefined;
      if (type === 'complete') {
        session.finished = entries.size === moves.length;
        session.mainEntries = entries;
        setStatus('Анализ завершён');
      } else if (type === 'failure') fail(message.error || 'Stockfish остановился.');
      else if (type === 'stopped') fail('Разбор остановлен.');

    }

    function flipped() {
      const firstFile = [...board.querySelectorAll('.coordinates text')]
        .map(node => node.textContent.trim()).find(text => /^[a-h]$/.test(text));
      if (firstFile) return firstFile === 'h';
      return board.classList.contains('flipped') || new URLSearchParams(location.search).get('flip') === 'true';
    }

    function selectedMove(node) {
      return node.querySelector('.node-highlight-content.selected') || node.matches('[aria-current="step"], .selected');
    }

    function analyzeSelectedVariant(notation, key) {
      const currentPlacement = positionFromBoard(board);
      if (!currentPlacement) return;
      const signature = `${key}|${currentPlacement}`;
      if (variantJob) return;
      if (lastVariantAttempt?.signature !== signature) lastVariantAttempt = {signature, count: 0, next: 0};
      const attempt = lastVariantAttempt;
      if (attempt.count >= 3 || Date.now() < attempt.next) return;
      attempt.count++;
      const job = {id: crypto.randomUUID()};
      variantJob = job;
      void request({type: 'inline-variant', id: job.id, notation, placement: currentPlacement}).then(({entry}) => {
        if (disposed || !entry?.played?.score || !labels[entry.kind]) return;
        variantEntries.set(key, entry);
        if (lastVariantAttempt === attempt) lastVariantAttempt = undefined;
      }).catch(() => {
        // The board may still be animating, or the engine may be starting.
      }).finally(() => {
        if (variantJob === job) variantJob = undefined;
        attempt.next = Date.now() + 250;
        schedule();
      });
    }

    function updateMarkers() {
      if (layer.parentElement !== board) board.append(layer);
      const visible = new Set();
      let current;
      function mark(node, entry, title) {
        if (nativeIcon(node)) return;
        visible.add(node);
        const existing = markers.get(node);
        if (existing?.dataset.sfKind === entry.kind && existing.title === title && existing.isConnected) return;
        existing?.remove();
        const icon = makeIcon(entry.kind, title);
        node.prepend(icon);
        markers.set(node, icon);
      }
      for (const node of mainlineNodes(list)) {
        const index = moveIndex(node);
        const move = moves[index];
        const entry = entries.get(index);
        if (!entry || !move || sanKey(sanFrom(node)) !== sanKey(move.san)) continue;
        if (selectedMove(node)) {
          current = {move, entry, title: labels[entry.kind]};
        }
        mark(node, entry, labels[entry.kind]);
      }
      const selectedMain = current;
      let selectedVariant = false;
      if (session.mainline) {
        for (const {node, notation} of variantPositions(list, session.mainline)) {
          const selected = selectedMove(node);
          if (selected) { selectedVariant = true; current = undefined; }
          if (!notation) continue;
          const key = notation.map(sanKey).join(' ');
          const entry = variantEntries.get(key);
          if (entry) {
            const title = variantTitle(entry);
            if (selected) {
              lastVariantAttempt = undefined;
              current = {move: entry.move, entry, title};
              session.lastShownVariant = current;
            }
            mark(node, entry, title);
          } else if (selected) {
            analyzeSelectedVariant(notation, key);
          }
        }
      }
      if (!selectedVariant) {
        lastVariantAttempt = undefined;
        if (selectedMain) session.lastShownVariant = undefined;
        else current ||= session.lastShownVariant;
      }
      for (const [node, icon] of markers) {
        if (!visible.has(node)) { icon.remove(); markers.delete(node); }
      }
      if (current && !nativeIcon(board)) {
        const after = current.move.after;
        if (!placement.has(after)) placement.set(after, positionFromFen(after));
        if (placement.get(after) === positionFromBoard(board)) {
          const [file, rank] = current.move.to;
          const isFlipped = flipped();
          const x = files.indexOf(file);
          const y = Number(rank) - 1;
          const left = ((isFlipped ? 7 - x : x) + 0.82) * 12.5 + '%';
          const top = ((isFlipped ? y : 7 - y) + 0.19) * 12.5 + '%';
          if (!badge || badge.dataset.sfKind !== current.entry.kind || badge.title !== current.title) {
            badge?.remove();
            badge = makeIcon(current.entry.kind, current.title);
            layer.append(badge);
          }
          if (badge.style.left !== left) badge.style.left = left;
          if (badge.style.top !== top) badge.style.top = top;
          return;
        }
      }
      badge?.remove();
      badge = undefined;
    }

    function schedule() {
      if (disposed || frame !== undefined) return;
      frame = requestAnimationFrame(() => { frame = undefined; updateMarkers(); refreshReport(); });
    }

    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.type !== 'childList' ||
          [...change.addedNodes, ...change.removedNodes].some(node => !node.classList?.contains('sf-move-icon')))) {
        schedule();
      }
    });
    observer.observe(board, {subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'data-square']});
    observer.observe(list, {subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'data-node', 'data-san', 'data-figurine', 'data-notation', 'aria-current', 'hidden', 'aria-hidden']});
    chrome.runtime.onMessage.addListener(receive);
    if (session.mainline) schedule();
    checkAuto();
    return {
      path, board, list, refresh: schedule, checkAuto,
      needsVariantRetry: () => !variantJob && lastVariantAttempt?.count < 3,
      show: () => {
        checkAuto();
        if (attempted || session.finished) setReportOpen(true, true);
      },
      destroy() {
        disposed = true;
        observer.disconnect();
        cancelAnimationFrame(frame);
        cancel();
        if (variantJob) void request({type: 'inline-variant-stop', id: variantJob.id}).catch(() => {});
        for (const icon of markers.values()) icon.remove();
        sidebar?.classList.remove('sf-report-host', 'sf-report-showing');
        switchRow.remove();
        report.root.remove();
        layer.remove();
        chrome.runtime.onMessage.removeListener(receive);
      }
    };
  }

  let previousAddress;
  function sync() {
    const path = gameId();
    const board = path && document.querySelector(boardSelector);
    const list = path && document.querySelector(listSelector);
    const navigated = previousAddress !== location.href;
    previousAddress = location.href;
    if (mounted && mounted.path === path && mounted.board === board && mounted.list === list) {
      if (navigated || mounted.needsVariantRetry()) mounted.refresh();
      mounted.checkAuto();
      return;
    }
    mounted?.destroy();
    if (variantSession?.path !== path) variantSession = path ? {path, entries: new Map()} : undefined;
    mounted = board && list ? mount(path, board, list, variantSession) : undefined;
  }

  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type !== 'show-inline-report') return;
    sync();
    if (!mounted) return;
    mounted.show();
    respond({opened: true});
  });
  sync();
  window.addEventListener('popstate', sync);
  window.navigation?.addEventListener('navigatesuccess', sync);
  setInterval(sync, 500);
})();
