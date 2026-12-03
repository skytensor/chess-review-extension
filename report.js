(() => {
  const colors = ['#f1ce89', '#b4b6dd'];
  const important = new Set(['brilliant', 'great', 'mistake', 'miss', 'blunder']);
  const figures = {q: 9, r: 5, b: 3, n: 3};
  const decimal = new Intl.NumberFormat('ru', {maximumFractionDigits: 1, minimumFractionDigits: 1});
  const signed = new Intl.NumberFormat('ru', {signDisplay: 'exceptZero', maximumFractionDigits: 2});
  const sideIndex = color => color === 'w' ? 0 : 1;

  function chances(score) {
    if (score.type === 'mate') return score.value > 0 ? 100 : 0;
    return 100 / (1 + Math.exp(-0.00368208 * score.value));
  }

  function accuracy(entry) {
    const drop = Math.max(0, chances(entry.best.score) - chances(entry.played.score));
    return Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * drop) - 3.1669));
  }

  function phase(entry, index) {
    const pieces = entry.move.before.split(' ')[0].toLowerCase();
    const material = [...pieces].reduce((sum, piece) => sum + (figures[piece] || 0), 0);
    if (material <= 26 || (!pieces.includes('q') && material <= 32)) return 2;
    return entry.kind === 'book' || index < 20 ? 0 : 1;
  }

  function positionText(entry) {
    const {type, value} = entry.played.score;
    const white = entry.move.color === 'w' ? value : -value;
    if (type === 'mate') return `Мат в ${Math.abs(value)} (${white > 0 ? 'белые' : 'чёрные'})`;
    return `${signed.format(white / 100)} за белых`;
  }

  function average(values) {
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : undefined;
  }

  function percent(value) {
    return value === undefined ? '—' : `${decimal.format(value)} %`;
  }

  function estimate(rating, values) {
    if (!Number.isFinite(rating) || values.length < 5) return '—';
    return `≈ ${Math.max(100, Math.round((rating + 12 * (average(values) - 80)) / 50) * 50)}`;
  }

  function createReport({add, onSelect, onRetry, onClose, labels, makeIcon}) {
    const root = document.createElement('section');
    root.className = 'sf-game-report';
    root.hidden = true;
    root.setAttribute('aria-label', 'Локальный разбор партии');
    const head = add(root, 'header', '', 'sf-report-heading');
    add(head, 'strong', 'Локальный разбор');
    const close = add(head, 'button', 'К ходам', 'sf-report-close');
    close.type = 'button';
    close.addEventListener('click', onClose || (() => {}));
    const body = add(root, 'div', '', 'sf-report-body');
    const progress = add(body, 'span', '', 'sf-report-progress');
    const retry = add(body, 'button', 'Повторить', 'sf-report-mode');
    retry.type = 'button';
    retry.hidden = true;
    retry.addEventListener('click', onRetry);
    const state = add(body, 'p', '', 'sf-report-state');
    state.setAttribute('role', 'status');
    const content = add(body, 'div');
    content.hidden = true;

    const tabs = add(content, 'div', '', 'sf-report-modes');
    const modeButtons = ['Оценка позиции', 'Точность по ходам'].map((label, index) => {
      const control = add(tabs, 'button', label, 'sf-report-mode');
      control.type = 'button';
      control.addEventListener('click', () => { mode = index; draw(); });
      return control;
    });
    const canvas = add(content, 'canvas', '', 'sf-report-chart');
    canvas.width = 840;
    canvas.height = 435;
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'График партии, стрелки влево и вправо меняют ход');
    const legend = add(content, 'div', '', 'sf-report-legend');
    add(legend, 'span', 'Белые');
    add(legend, 'span', 'Чёрные');
    const detail = add(content, 'output', '', 'sf-report-point');
    function goTo(index) {
      if (!points[index]) return;
      preview = index;
      draw();
      onSelect(index);
    }

    function followPointer(event) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !points.length) return;
      const offset = (event.clientX - rect.left) / rect.width * canvas.width;
      const index = Math.max(0, Math.min(points.length - 1,
        Math.round((offset - 20) / (canvas.width - 40) * Math.max(1, points.length - 1))));
      if (pointUnderPointer === index && event.type === 'pointermove') return;
      pointUnderPointer = index;
      goTo(index);
    }

    canvas.addEventListener('pointermove', event => {
      if (event.pointerType !== 'touch') followPointer(event);
    });
    canvas.addEventListener('pointerleave', () => { pointUnderPointer = undefined; });
    canvas.addEventListener('click', followPointer);
    canvas.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const index = preview ?? selection;
      const last = points.findLastIndex(Boolean);
      if (last < 0) return;
      const destination = event.key === 'Home' ? 0 : event.key === 'End' ? last :
        Math.max(0, Math.min(last, index + (event.key === 'ArrowLeft' ? -1 : 1)));
      goTo(destination);
    });

    const grid = add(content, 'table', '', 'sf-report-players sf-report-table');
    const playerHead = add(add(grid, 'thead'), 'tr');
    add(playerHead, 'th', 'Игроки').scope = 'col';
    const metrics = add(grid, 'tbody');
    const metricRows = ['Точность', 'Рейтинг', 'Уровень партии'].map(label => {
      const row = add(metrics, 'tr');
      add(row, 'th', label).scope = 'row';
      return row;
    });
    const cards = ['Белые', 'Чёрные'].map(side => {
      const name = add(playerHead, 'th', side);
      name.scope = 'col';
      const [exact, rating, performance] = metricRows.map(row => add(row, 'td', '—'));
      exact.className = 'sf-report-accuracy';
      return {side, name, exact, rating, performance};
    });
    const breakdown = add(content, 'section', '', 'sf-report-details');
    add(breakdown, 'h3', 'Статистика ходов и этапов');
    const table = add(breakdown, 'table', '', 'sf-report-table');
    const heading = add(add(table, 'thead'), 'tr');
    ['Категория', 'Белые', 'Чёрные'].forEach(text => add(heading, 'th', text).scope = 'col');
    const rows = add(table, 'tbody');
    let points = [];
    let selection = -1;
    let preview;
    let pointUnderPointer;
    let mode = 0;
    let renderedState;
    let renderedSize = -1;

    function draw() {
      modeButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === mode)));
      legend.hidden = mode === 0;
      const index = preview ?? selection;
      const marker = points[index];
      detail.textContent = marker
        ? `${Math.floor(index / 2) + 1}${marker.entry.move.color === 'w' ? '.' : '…'} ${marker.entry.move.san} · ${mode ? percent(marker.accuracy) : positionText(marker.entry)}`
        : mode ? 'Линии показывают точность каждого хода' : 'Выше средней линии — преимущество белых';
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const {width, height} = canvas;
      ctx.clearRect(0, 0, width, height);
      const x = i => 20 + i / Math.max(1, points.length - 1) * (width - 40);
      const y = point => {
        const value = mode ? point.accuracy / 100 : point.whiteChances / 100;
        return 15 + (1 - value) * (height - 30);
      };
      ctx.strokeStyle = '#ffffff37';
      ctx.lineWidth = 1.8;
      for (const fraction of [0.25, 0.5, 0.75]) {
        ctx.beginPath(); ctx.moveTo(20, height * fraction); ctx.lineTo(width - 20, height * fraction); ctx.stroke();
      }
      const visiblePoints = points.flatMap((point, i) => point ? [{point, i}] : []);
      if (!mode && visiblePoints.length) {
        ctx.beginPath();
        ctx.moveTo(x(visiblePoints[0].i), height / 2);
        for (const {point, i} of visiblePoints) ctx.lineTo(x(i), y(point));
        ctx.lineTo(x(visiblePoints.at(-1).i), height / 2);
        ctx.fillStyle = '#f1ce8933';
        ctx.fill();
      }
      const series = mode ? [0, 1] : [undefined];
      for (const side of series) {
        ctx.strokeStyle = side === undefined ? colors[0] : colors[side];
        ctx.lineWidth = 4;
        ctx.beginPath();
        let started = false;
        for (const [i, point] of points.entries()) {
          if (!point || (side !== undefined && point.side !== side)) continue;
          if (started) ctx.lineTo(x(i), y(point)); else ctx.moveTo(x(i), y(point));
          started = true;
        }
        ctx.stroke();
      }
      for (const [i, point] of points.entries()) {
        if (!point || (i !== index && !important.has(point.entry.kind))) continue;
        ctx.beginPath();
        ctx.fillStyle = i === index ? '#fff5e8' : !mode && ['mistake', 'miss', 'blunder'].includes(point.entry.kind) ? '#f09a83' : colors[point.side];
        ctx.arc(x(i), y(point), i === index ? 7 : 4.8, 0, Math.PI * 2);
        ctx.fill();
      }
      if (marker) {
        ctx.beginPath();
        ctx.strokeStyle = '#fff5e8a0';
        ctx.lineWidth = 2;
        ctx.moveTo(x(index), 12); ctx.lineTo(x(index), height - 12); ctx.stroke();
      }
    }

    function update({entries, total, players, status, activeIndex, finished, failed}) {
      const size = entries.size;
      const stateKey = JSON.stringify([total, players, status, finished, failed]);
      content.hidden = size === 0;
      retry.hidden = !failed;
      if (renderedState !== stateKey || renderedSize !== size) {
        progress.hidden = finished || failed || !total;
        progress.textContent = total ? `Stockfish · ${size} из ${total}` : '';
        state.textContent = failed || !size ? status : '';
        state.hidden = !state.textContent;
        points = Array.from({length: total}, (_, index) => {
          const entry = entries.get(index);
          if (!entry) return undefined;
          const side = sideIndex(entry.move.color);
          const win = chances(entry.played.score);
          return {entry, side, accuracy: accuracy(entry), whiteChances: side ? 100 - win : win, phase: phase(entry, index)};
        });
        const sides = [0, 1].map(side => points.filter(point => point?.side === side));
        cards.forEach(({side, name, exact, rating, performance}, index) => {
          const player = players[index];
          name.textContent = player.name || side;
          name.title = side;
          const values = sides[index].map(point => point.accuracy);
          exact.textContent = percent(average(values));
          rating.textContent = player.rating ?? '—';
          performance.textContent = finished ? estimate(player.rating, values) : '—';
        });
        rows.replaceChildren();
        function row(title, pair, iconKind) {
          const line = add(rows, 'tr');
          const heading = add(line, 'th');
          heading.scope = 'row';
          if (iconKind && size) {
            const icon = makeIcon(iconKind);
            icon.setAttribute('aria-hidden', 'true');
            heading.append(icon, ' ');
          }
          heading.append(title);
          pair.forEach(value => add(line, 'td', String(value)));
        }
        for (const [kind, label] of Object.entries(labels)) row(label, sides.map(side => side.filter(point => point.entry.kind === kind).length), kind);
        ['Дебют', 'Миттельшпиль', 'Эндшпиль'].forEach((label, phase) =>
          row(label, sides.map(side => percent(average(side.filter(point => point.phase === phase).map(point => point.accuracy))))));
        renderedState = stateKey;
        renderedSize = size;
      }
      if (selection !== activeIndex) preview = undefined;
      selection = activeIndex;
      if (size) draw();
    }

    return {root, close, update};
  }

  globalThis.createSfGameReport = createReport;
})();
