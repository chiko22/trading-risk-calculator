'use strict';

// Exact decimal fractions prevent floating-point errors at lot-step boundaries.
function fraction(value) {
  const raw = String(value).trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || raw.length > 32 || !(Number(raw) > 0)) {
    throw new Error('Введите положительные числа (до 32 символов, без экспоненты).');
  }
  const [whole, decimals = ''] = raw.split('.');
  return { n: BigInt((whole || '0') + decimals), d: 10n ** BigInt(decimals.length) };
}
const mul = (a, b) => ({ n: a.n * b.n, d: a.d * b.d });
const div = (a, b) => ({ n: a.n * b.d, d: a.d * b.n });
const sub = (a, b) => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const add = (a, b) => ({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
const asNumber = a => Number(a.n) / Number(a.d);
const hundred = { n: 100n, d: 1n };

function calculateRisk(data) {
  const { deposit, risk, entry, stop, contract, step } = Object.fromEntries(
    ['deposit', 'risk', 'entry', 'stop', 'contract', 'step'].map(key => [key, fraction(data[key])])
  );
  if (risk.n > 100n * risk.d) throw new Error('Риск не может превышать 100%.');
  if (!['BUY', 'SELL'].includes(data.direction)) throw new Error('Выберите BUY или SELL.');
  if (!['1', '2', '3', '4'].includes(String(data.rr))) throw new Error('Некорректный Risk/Reward.');
  const rr = fraction(data.rr);
  const buy = data.direction === 'BUY';
  const distance = buy ? sub(entry, stop) : sub(stop, entry);
  if (distance.n <= 0n) throw new Error(buy ? 'Для BUY Stop Loss должен быть ниже входа.' : 'Для SELL Stop Loss должен быть выше входа.');
  const tp = buy ? add(entry, mul(distance, rr)) : sub(entry, mul(distance, rr));
  if (tp.n <= 0n) throw new Error('Take Profit должен быть положительным.');
  const budget = div(mul(deposit, risk), hundred);
  const perLot = mul(distance, contract);
  const rawSteps = div(budget, mul(perLot, step));
  // BigInt division truncates positive values downward, without epsilon.
  const steps = rawSteps.n / rawSteps.d;
  const lot = mul({ n: steps, d: 1n }, step);
  const actual = mul(lot, perLot);
  const percent = mul(div(actual, deposit), hundred);
  const profit = mul(actual, rr);
  return { lot, budget, distance, tp, actual, percent, profit, tradable: steps > 0n };
}

// Exact formatting for lot and price; money/risk shown approximately.
function exactDecimal(a) {
  const whole = a.n / a.d;
  let remainder = a.n % a.d;
  let digits = '';
  while (remainder !== 0n) {
    remainder *= 10n;
    digits += String(remainder / a.d);
    remainder %= a.d;
  }
  return String(whole) + (digits ? '.' + digits : '');
}
const money = a => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'USD' }).format(asNumber(a));

if (typeof document !== 'undefined') {
  const form = document.getElementById('risk-form');
  const error = document.getElementById('error');
  const status = document.getElementById('status');
  const storageStatus = document.getElementById('storage-status');
  const chartPanel = document.getElementById('chart-panel');
  const chart = document.getElementById('trade-chart');
  const chartStatus = document.getElementById('chart-status');
  const copyButton = document.getElementById('copy-results');
  const copyStatus = document.getElementById('copy-status');
  const manualCopy = document.getElementById('manual-copy');
  const copyText = document.getElementById('copy-text');
  let copyPending = false;
  const settingsKey = 'tradingRiskCalculator.settings.v1';
  const settingsFields = ['deposit', 'risk', 'direction', 'entry', 'stop', 'rr', 'contract', 'step'];
  const defaultSettings = { deposit: '10000', risk: '0.5', direction: 'BUY', entry: '4000', stop: '3995', rr: '2', contract: '100', step: '0.01' };
  const riskPresets = ['0.25', '0.5', '1', '2'];
  const presetButtons = form.querySelectorAll('[data-risk]');
  const ids = ['lot', 'budget', 'distance', 'tp', 'actual', 'percent', 'profit'];
  const show = (id, value) => { document.getElementById(id).textContent = value; };
  let lastCalculation = null;

  function getFormData() {
    return Object.fromEntries(new FormData(form));
  }

  function validateSettings(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).length !== settingsFields.length ||
        !settingsFields.every(key => Object.prototype.hasOwnProperty.call(data, key) &&
          typeof data[key] === 'string')) {
      throw new Error('Некорректная структура настроек.');
    }
    for (const key of settingsFields) {
      if (key !== 'direction' && !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(data[key])) {
        throw new Error('Некорректный формат числа.');
      }
    }
    // Reuse the protected engine to validate the complete trade, without changing UI state.
    calculateRisk(data);
    return Object.fromEntries(settingsFields.map(key => [key, data[key]]));
  }

  function saveSettings() {
    let settings;
    try {
      settings = validateSettings(getFormData());
    } catch {
      storageStatus.textContent = 'Параметры не сохранены: проверьте введённые значения.';
      return false;
    }
    try {
      localStorage.setItem(settingsKey, JSON.stringify(settings));
      storageStatus.textContent = 'Параметры сохранены локально.';
      return true;
    } catch {
      storageStatus.textContent = 'Не удалось сохранить параметры. Расчёт доступен.';
      return false;
    }
  }

  function applySettings(data) {
    const settings = validateSettings(data);
    // Validate the whole object before modifying any field; programmatic updates invalidate results.
    invalidateResults();
    for (const key of settingsFields) form.elements.namedItem(key).value = settings[key];
    updateRiskPresets();
    status.textContent = 'Параметры изменены. Выполните расчёт.';
  }

  function loadSettings() {
    let stored;
    try {
      stored = localStorage.getItem(settingsKey);
    } catch {
      storageStatus.textContent = 'Хранилище недоступно. Расчёт доступен без восстановления настроек.';
      return false;
    }
    if (stored === null) {
      storageStatus.textContent = 'Сохранённых параметров нет. Используются исходные значения.';
      return false;
    }
    try {
      applySettings(JSON.parse(stored));
      storageStatus.textContent = 'Сохранённые параметры восстановлены.';
      return true;
    } catch {
      storageStatus.textContent = 'Сохранённые параметры некорректны и не применены.';
      return false;
    }
  }

  function invalidateResults() {
    lastCalculation = null;
    clearTradeChart();
    clearCopyState();
    error.hidden = true;
    error.textContent = '';
    status.textContent = '';
    status.className = 'muted';
    ids.forEach(id => show(id, '—'));
  }

  function handleFormChange() {
    invalidateResults();
    updateRiskPresets();
    status.textContent = 'Параметры изменены. Выполните расчёт.';
    saveSettings();
  }

  function getActiveRiskPreset() {
    try {
      const current = fraction(form.elements.namedItem('risk').value);
      return riskPresets.find(value => {
        const preset = fraction(value);
        return current.n * preset.d === preset.n * current.d;
      });
    } catch {
      return undefined;
    }
  }

  function updateRiskPresets() {
    const active = getActiveRiskPreset();
    presetButtons.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.risk === active));
    });
  }

  function setRiskPreset(value) {
    if (!riskPresets.includes(value)) return;
    if (getActiveRiskPreset() === value) {
      updateRiskPresets();
      return;
    }
    form.elements.namedItem('risk').value = value;
    handleFormChange();
  }

  function resetSettings() {
    invalidateResults();
    for (const key of settingsFields) form.elements.namedItem(key).value = defaultSettings[key];
    updateRiskPresets();
    status.textContent = 'Параметры сброшены. Выполните расчёт.';
    try {
      localStorage.removeItem(settingsKey);
      storageStatus.textContent = 'Сохранённые параметры удалены.';
    } catch {
      storageStatus.textContent = 'Форма сброшена, но сохранённые параметры не удалось удалить. Старые настройки могут восстановиться при перезагрузке.';
    }
  }

  function clearTradeChart() {
    chartPanel.hidden = true;
    chartStatus.textContent = '';
    try {
      chart.replaceChildren();
    } catch {
      chartStatus.textContent = 'Схема недоступна. Числовой расчёт работает независимо.';
    }
  }

  function renderTradeChart() {
    clearTradeChart();
    if (!lastCalculation || !lastCalculation.result.tradable) return;
    try {
      const { parameters, result } = lastCalculation;
      const buy = parameters.direction === 'BUY';
      const rr = Number(parameters.rr);
      // Coordinates depend only on the validated R/R, never on subtracting Number prices.
      const top = 28, bottom = 228, height = bottom - top;
      const riskHeight = height / (1 + rr);
      const entryY = buy ? bottom - riskHeight : top + riskHeight;
      const entry = exactDecimal(fraction(parameters.entry));
      const stop = exactDecimal(fraction(parameters.stop));
      const tp = exactDecimal(result.tp);
      const ns = 'http://www.w3.org/2000/svg';
      const group = document.createElementNS(ns, 'g');
      const addNode = (tag, attributes, text) => {
        const node = document.createElementNS(ns, tag);
        Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, String(value)));
        if (text !== undefined) node.textContent = text;
        group.appendChild(node);
        return node;
      };
      addNode('title', { id: 'trade-chart-title' }, `Позиция ${parameters.direction}, риск/прибыль 1:${parameters.rr}`);
      addNode('desc', { id: 'trade-chart-description' }, `Entry ${entry}; Stop Loss ${stop}; Take Profit ${tp}. ${buy ? 'Сверху вниз: TP, Entry, SL.' : 'Сверху вниз: SL, Entry, TP.'} Зона риска −1R, зона прибыли +${parameters.rr}R. Высоты зон пропорциональны расстояниям до уровней.`);
      addNode('rect', { x: 12, y: buy ? entryY : top, width: 296, height: riskHeight, class: 'chart-risk-zone', 'data-zone': 'risk' });
      addNode('rect', { x: 12, y: buy ? top : entryY, width: 296, height: height - riskHeight, class: 'chart-profit-zone', 'data-zone': 'profit' });
      const levels = [
        { key: 'tp', label: 'TP', name: 'Take Profit', price: tp, y: buy ? top : bottom, color: 'gain' },
        { key: 'entry', label: 'Entry', name: 'Entry', price: entry, y: entryY, color: 'chart-entry' },
        { key: 'stop', label: 'SL', name: 'Stop Loss', price: stop, y: buy ? bottom : top, color: 'loss' }
      ].sort((a, b) => a.y - b.y);
      levels.forEach(level => {
        addNode('line', { x1: 12, x2: 308, y1: level.y, y2: level.y, class: `chart-line ${level.color}`, 'data-level': level.key, ...(level.key === 'entry' ? {} : { 'stroke-dasharray': '6 4' }) });
        addNode('text', { x: 300, y: level.y - 7, 'text-anchor': 'end', class: `chart-label ${level.color}` }, level.label);
      });
      addNode('text', { x: 100, y: (buy ? entryY : top) + riskHeight / 2, 'dominant-baseline': 'middle', 'text-anchor': 'middle', class: 'chart-label loss' }, '−1R');
      addNode('text', { x: 100, y: (buy ? top : entryY) + (height - riskHeight) / 2, 'dominant-baseline': 'middle', 'text-anchor': 'middle', class: 'chart-label gain' }, `+${parameters.rr}R`);
      // Exact prices have their own rows below the geometry, so long decimals never crowd level lines.
      let labelY = 266;
      levels.forEach(level => {
        addNode('text', { x: 12, y: labelY, class: `chart-label ${level.color}` }, level.name);
        const priceNode = addNode('text', { class: 'chart-price', 'data-price': level.key });
        const chunks = level.price.match(/.{1,22}/g);
        chunks.forEach(chunk => {
          labelY += 23;
          const span = document.createElementNS(ns, 'tspan');
          span.setAttribute('x', '12');
          span.setAttribute('y', String(labelY));
          span.textContent = chunk;
          priceNode.appendChild(span);
        });
        labelY += 34;
      });
      chart.setAttribute('viewBox', `0 0 320 ${labelY - 10}`);
      chart.replaceChildren(group);
      chartPanel.hidden = false;
    } catch {
      clearTradeChart();
      chartStatus.textContent = 'Не удалось построить схему. Числовые результаты расчёта сохранены.';
    }
  }

  function updateCopyAvailability() {
    copyButton.disabled = copyPending || !lastCalculation || !lastCalculation.result.tradable;
  }

  function clearCopyState() {
    copyStatus.textContent = '';
    copyText.value = '';
    manualCopy.hidden = true;
    // Keep the lock until an already started clipboard write settles; it cannot be cancelled.
    updateCopyAvailability();
  }

  function formatResultsForCopy(snapshot) {
    const { parameters: p, result: r } = snapshot;
    return [
      'TRADING RISK CALCULATOR v1.1',
      'Инструмент: XAUUSD',
      `Направление: ${p.direction}`,
      `Депозит, USD: ${exactDecimal(fraction(p.deposit))}`,
      `Выбранный риск: ${exactDecimal(fraction(p.risk))}%`,
      `Размер позиции: ${exactDecimal(r.lot)} lot`,
      `Entry: ${exactDecimal(fraction(p.entry))}`,
      `Stop Loss: ${exactDecimal(fraction(p.stop))}`,
      `Take Profit: ${exactDecimal(r.tp)}`,
      `Risk/Reward: 1:${p.rr}`,
      `Размер контракта: ${exactDecimal(fraction(p.contract))} унций`,
      `Шаг лота: ${exactDecimal(fraction(p.step))}`,
      `Допустимый риск: ${money(r.budget)}`,
      `Фактический риск: ${money(r.actual)} (${asNumber(r.percent).toLocaleString('ru-RU', { maximumFractionDigits: 6 })}%)`,
      `Потенциальная прибыль: ${money(r.profit)}`,
      'Объём округлён вниз до шага лота.',
      'Расчёт не учитывает спред, комиссии, проскальзывание, маржу и ограничения брокера. Шаг лота считается также минимальным лотом; проверьте спецификацию XAUUSD у брокера.'
    ].join('\n');
  }

  function fallbackCopy(text) {
    let temporary;
    const previousFocus = document.activeElement;
    try {
      temporary = document.createElement('textarea');
      temporary.value = text;
      temporary.readOnly = true;
      temporary.setAttribute('aria-label', 'Временное поле копирования');
      temporary.style.position = 'fixed';
      temporary.style.left = '-9999px';
      document.body.appendChild(temporary);
      temporary.focus({ preventScroll: true });
      temporary.select();
      return typeof document.execCommand === 'function' && document.execCommand('copy') === true;
    } catch {
      return false;
    } finally {
      if (temporary) temporary.remove();
      try { if (previousFocus && previousFocus.isConnected) previousFocus.focus({ preventScroll: true }); } catch { /* Focus restoration is best-effort. */ }
    }
  }

  async function copyResults() {
    if (copyPending || !lastCalculation || !lastCalculation.result.tradable) return;
    const snapshot = lastCalculation;
    const text = formatResultsForCopy(snapshot);
    copyPending = true;
    clearCopyState();
    copyStatus.textContent = 'Копирование…';
    try {
      let copied = false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          copied = true;
        }
      } catch { /* Continue with the fallback only if this snapshot is still current. */ }
      if (lastCalculation !== snapshot) return;
      if (!copied) copied = fallbackCopy(text);
      if (lastCalculation !== snapshot) return;
      if (copied) {
        copyStatus.textContent = 'Результаты скопированы.';
      } else {
        copyText.value = text;
        manualCopy.hidden = false;
        copyStatus.textContent = 'Автоматическое копирование недоступно. Выделите текст ниже и скопируйте вручную.';
      }
    } finally {
      copyPending = false;
      updateCopyAvailability();
    }
  }

  function render() {
    invalidateResults();
    try {
      const parameters = getFormData();
      const result = calculateRisk(parameters);
      show('lot', exactDecimal(result.lot));
      show('budget', money(result.budget));
      show('distance', exactDecimal(result.distance));
      show('tp', exactDecimal(result.tp));
      show('actual', money(result.actual));
      show('percent', asNumber(result.percent).toLocaleString('ru-RU', { maximumFractionDigits: 6 }) + '%');
      show('profit', money(result.profit));
      status.textContent = result.tradable ? 'Объём округлён вниз до шага лота.' : 'Сделка не соответствует допустимому риску: объём меньше минимального лота.';
      if (!result.tradable) status.className = 'loss';
      lastCalculation = { parameters, result };
    } catch (err) {
      invalidateResults();
      error.textContent = err.message;
      error.hidden = false;
      return;
    }
    renderTradeChart();
    updateCopyAvailability();
  }
  form.addEventListener('submit', event => { event.preventDefault(); render(); saveSettings(); });
  form.addEventListener('input', handleFormChange);
  form.addEventListener('change', handleFormChange);
  presetButtons.forEach(button => button.addEventListener('click', () => setRiskPreset(button.dataset.risk)));
  document.getElementById('reset-settings').addEventListener('click', resetSettings);
  copyButton.addEventListener('click', copyResults);
  loadSettings();
  updateRiskPresets();
  render();
}
if (typeof module !== 'undefined') module.exports = { calculateRisk, exactDecimal };
