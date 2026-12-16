const BASE_PATH = window.BASE_PATH;
const API_BASE = `${BASE_PATH}/api/schedule`;
const STATUS_API = `${BASE_PATH}/api/status`;
const LABEL_NOW_OPEN = '🟢 営業中';
const LABEL_PREPARING = '🟡 準備中';
const LABEL_CLOSED = '🔵 営業終了';
// 毎朝の自動更新が、この日数以上止まっていたら利用者に知らせる。
// 休日や GitHub Actions の遅れで1日飛ぶことがあるので、余裕をもたせている。
const STALE_DAYS = 7;

/**
 * HTML 特殊文字をエスケープする。
 * @param {string} s
 * @returns {string}
 */
function escapeHtml(s) {
    return (s == null ? '' : String(s)).replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

let currentData = null;
let master = null;
// 描画したカードの id を並び順に持つ。マップで先頭に移したカードを元の順に戻すのに使う。
let renderedCardIds = [];

// 表示中のページがマップかどうか。マップでは一覧の形でカードを並べる
const currentPath = window.location.pathname.replace(/\/$/, '');
const isMapPage = currentPath.endsWith('/map') || currentPath.endsWith('/map/index.html') || currentPath.endsWith('/map.html');

const currentView = isMapPage ? 'list' : 'grid';

function getTargetDateStr() {
    const urlParams = new URLSearchParams(window.location.search);
    const dateStr = urlParams.get('date');

    if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const [year, month, day] = dateStr.split('-').map(Number);

        // タイムゾーンへの依存を避け、日付の自動補正を検出するためUTCで比較する。
        const date = new Date(0);
        date.setUTCFullYear(year, month - 1, day);

        if (
            date.getUTCFullYear() === year &&
            date.getUTCMonth() === month - 1 &&
            date.getUTCDate() === day
        ) {
            return dateStr;
        }
    }
    // 未指定、today、または不正な日付の場合は日本時間の今日を返す
    return todayJst();
}

function todayJst() {
    return new Date().toLocaleDateString('sv-SE', {
        timeZone: 'Asia/Tokyo'
    });
}

function reloadPage() {
    const targetDateStr = getTargetDateStr();
    const realWorldToday = todayJst();
    if (targetDateStr === realWorldToday) {
        window.location.search = '';
    } else {
        window.location.reload();
    }
}

function getShopStatus(startTime, endTime, targetDateStr) {
    const closedStatus = { label: '休業', class: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' };
    if (!startTime || !endTime || startTime === '00:00') return closedStatus;
    const todayStr = todayJst();

    const nowTime = new Date().toLocaleTimeString('en-GB', {
        timeZone: 'Asia/Tokyo',
        hour12: false
    });

    const [hours, minutes] = nowTime.split(':').map(Number);
    if (targetDateStr < todayStr) return { label: LABEL_CLOSED, class: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' };
    if (targetDateStr > todayStr) return { label: LABEL_PREPARING, class: 'bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400' };

    const nowTotal = hours * 60 + minutes;
    const [sh, sm] = startTime.split(':').map(Number);
    const [eh, em] = endTime.split(':').map(Number);
    if (nowTotal < (sh*60+sm)) return { label: LABEL_PREPARING, class: 'bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400' };
    if (nowTotal >= (sh*60+sm) && nowTotal < (eh*60+em)) return { label: LABEL_NOW_OPEN, class: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400' };
    return { label: LABEL_CLOSED, class: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' };
}

function updateElementText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function setElementDisplay(id, display) {
    const el = document.getElementById(id);
    if (el) {
        if (display === 'none') el.classList.add('hidden');
        else {
            el.classList.remove('hidden');
            if (display === 'flex') el.classList.add('flex');
        }
    }
}

/**
 * 毎朝の自動更新が止まっているときに、最終更新を赤字にし、注意書きを出す。
 * 更新に失敗すると公開まで進まないので、last_updated は最後に成功した時刻のまま残る。
 * @param {string} lastUpdated - /api/status の last_updated
 * @returns {boolean} 止まっていると判定したら true
 */
function showStaleNotice(lastUpdated) {
    const days = Math.floor((Date.now() - new Date(lastUpdated).getTime()) / 86400000);
    // 日時を読めないとき（NaN）は、止まっているとは判定しない
    if (!(days >= STALE_DAYS)) return false;

    const statusInfo = document.getElementById('status-info');
    if (statusInfo) {
        statusInfo.classList.remove('text-slate-400', 'dark:text-slate-500', 'italic');
        statusInfo.classList.add('text-red-600', 'dark:text-red-400', 'font-bold');
    }
    // スマートフォンでは右上の最終更新が小さく見落とされやすいので、一覧の上にも出す
    updateElementText('stale-notice-text', `自動更新が${days}日間止まっています。最新の営業情報は公式サイトで確認してください。`);
    setElementDisplay('stale-notice', 'flex');
    return true;
}

/**
 * 表示中の日付の月の食堂の PDF が、大学からまだ公開されていないときに注意書きを出す。
 * 日ごとの API の sources は休業日（日曜日やお盆の一斉休業など）にも空になるので、
 * 判定には /api/status の sources の month（PDF がカバーする月）を使う。
 * @param {string} targetDateStr - 表示中の日付（YYYY-MM-DD）
 * @param {Array<{month: string}>} statusSources - /api/status の sources
 */
function showUnpublishedNotice(targetDateStr, statusSources) {
    if (!Array.isArray(statusSources)) return;
    const month = targetDateStr.slice(0, 7);
    if (statusSources.some(s => s.month === month)) return;

    const thisMonth = todayJst().slice(0, 7);
    // 過去の月は、これから公開されることはないので出さない（提供範囲より前の日付など）
    if (month < thisMonth) return;
    // 今月の PDF がないのは、月初めに大学の公開が遅れているときなので、少し強く知らせる
    const text = month === thisMonth
        ? '今月の食堂・ショップの営業予定が、大学からまだ公開されていません。表示しているのは ATM やキッチンカーなどの予定だけなので、食堂・ショップの営業は公式サイトで確認してください。'
        : 'この月の食堂・ショップの営業予定は、大学からまだ公開されていません。表示しているのは、ATM やキッチンカーなどの予定だけです。';
    updateElementText('unpublished-notice-text', text);
    setElementDisplay('unpublished-notice', 'flex');
}

async function fetchData() {
    const targetDateStr = getTargetDateStr();

    const [year, month, day] = targetDateStr.split('-').map(Number);
    const dateObj = new Date(Date.UTC(year, month - 1, day));

    const dayOfWeek = ['日', '月', '火', '水', '木', '金', '土'][dateObj.getUTCDay()];

    updateElementText('current-date-display', `${targetDateStr} (${dayOfWeek})`);
    setElementDisplay('loading-overlay', 'flex');

    const current = new Date(Date.UTC(year, month - 1, day));

    const prev = new Date(current);
    prev.setUTCDate(prev.getUTCDate() - 1);

    const next = new Date(current);
    next.setUTCDate(next.getUTCDate() + 1);

    // 日付の移動のボタンは、PC の日付ナビとスマートフォンの操作バーに1組ずつあるので、両方に設定する
    document.querySelectorAll('[data-action="prev-day"]').forEach(btn => {
        btn.onclick = () => window.location.search = "date=" + prev.toISOString().slice(0, 10);
    });
    document.querySelectorAll('[data-action="next-day"]').forEach(btn => {
        btn.onclick = () => window.location.search = "date=" + next.toISOString().slice(0, 10);
    });
    document.querySelectorAll('[data-action="today"]').forEach(btn => {
        btn.onclick = () => window.location.search = '';
        btn.disabled = (targetDateStr === todayJst());
    });

    try {
        const [scheduleRes, statusRes, masterRes] = await Promise.all([
            fetch(`${API_BASE}/${targetDateStr}`),
            fetch(`${STATUS_API}`),
            fetch(`${BASE_PATH}/assets/facilities.json`)
        ]);

        if (masterRes.ok) master = await masterRes.json();
        // 情報元のモーダルで PDF の日付を出すのに使うので、先に読んでおく
        const status = statusRes.ok ? await statusRes.json() : null;

        const shopGrid = document.getElementById('shop-grid');
        if (scheduleRes.ok) {
            currentData = await scheduleRes.json();

            // カテゴリの一覧は、マスターに現れる順に並べ、キッチンカーは必ず最後に置く。
            // 表示フィルタの項目の順と、並び替えのカテゴリ順に使う。
            // マスターにキッチンカーの施設があっても途中に並ばないよう、集めるときは除いておく。
            const KITCHEN_CAR_CATEGORY = 'キッチンカー';
            const categories = [];
            if (master && master.facilities) {
                master.facilities.forEach(c => {
                    if (c.category && c.category !== KITCHEN_CAR_CATEGORY && !categories.includes(c.category)) {
                        categories.push(c.category);
                    }
                });
            }
            categories.push(KITCHEN_CAR_CATEGORY);

            // 絞り込みと並び替えの状態を読み、モーダルを準備する
            Filter.load();
            Sort.load();
            // 絞り込みや並び替えで描き直したときは、マップの強調をカーソルの位置に合わせ直す
            const rerender = () => render(isMapPage ? syncMapHighlight : undefined);
            Filter.initUI(categories, rerender);
            Sort.initUI(rerender, categories);

            // マップの操作は、最初の描画が終わってから一度だけ初期化する。
            // イベントは一覧とマップに委譲するので、描き直すたびに初期化し直す必要はない。
            render(isMapPage ? initMapInteractions : undefined);
            startShopStatusRefresh(rerender);
            renderProvenance(currentData.sources, status ? status.sources : []);
        } else if (shopGrid) {
            shopGrid.innerHTML = '<div class="col-span-full text-center text-slate-400 py-12">営業予定が見つかりませんでした</div>';
        }

        if (status) {
            const updated = new Date(status.last_updated).toLocaleString('sv-SE', {
                timeZone: 'Asia/Tokyo',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
            });
            updateElementText('status-info', '最終更新：' + updated);
            // 自動更新が止まっているときは、大学が公開済みの PDF を取り込めていないことがあるので、
            // 「まだ公開されていない」とは言えない。止まっていることの注意書きだけを出す。
            if (!showStaleNotice(status.last_updated)) {
                showUnpublishedNotice(targetDateStr, status.sources);
            }
            updateElementText('header-data-range', '提供範囲: ' + status.data_range.start + ' ～ ' + status.data_range.end);
        }
    } catch (e) {
        const shopGrid = document.getElementById('shop-grid');
        if (shopGrid) shopGrid.innerHTML = '<div class="col-span-full text-center text-red-400 py-12">エラーが発生しました</div>';
        console.error(e);
    } finally {
        setElementDisplay('loading-overlay', 'none');
    }
}

/**
 * 店舗のカードの HTML を作る。
 * @param {Object} shop - API の facilities の1件
 * @param {{label: string, class: string}} status - getShopStatus() の結果
 * @param {'grid'|'list'} view - カードの表示形式
 */
function buildCardHtml(shop, status, view) {
    const category = escapeHtml(shop.category || '店舗');
    const name = escapeHtml(shop.name);
    const location = escapeHtml(shop.location);
    const headline = shop.headline ? escapeHtml(shop.headline) : '';
    const note = shop.note ? escapeHtml(shop.note) : '';
    const startTime = escapeHtml(shop.start_time);
    const endTime = escapeHtml(shop.end_time);
    const id = escapeHtml(shop.id);
    // 常設ではない店舗や大学の管理外の店舗は、大学が公開している情報と区別できるようにバッジを付ける
    const temporaryBadge = shop.temporary
        ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 tracking-wider shrink-0">臨時</span>'
        : '';
    const linkHtml = (shop.url && /^https?:\/\//.test(shop.url))
        ? `<a href="${escapeHtml(shop.url)}" target="_blank" class="absolute inset-0 z-10" aria-label="${name}の情報を開く"></a>`
        : '';
    const linkIconHtml = linkHtml
        ? `<i class="bi bi-box-arrow-up-right text-[10px] text-slate-400 dark:text-slate-500 shrink-0" aria-hidden="true"></i>`
        : '';
    // 押せるカードだけを浮き上がらせ、リンクのないカードを押せるように見せない。
    // transition-all は、マップのページでカードを薄くする動きにも使うので、リンクの有無によらず付ける。
    const hoverClass = linkHtml
        ? (view === 'grid' ? 'hover:shadow-md hover:-translate-y-1' : 'hover:shadow-md')
        : '';
    let html = '';
    if (view === 'grid') {
        html = `
        <div id="card-${id}" data-location="${location}" class="group relative flex flex-col bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-3 shadow-sm transition-all duration-200 ${hoverClass}">
            <div class="flex justify-between items-start mb-2 gap-2">
                <div class="flex items-center gap-1 min-w-0">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 uppercase tracking-wider shrink-0">${category}</span>
                    ${temporaryBadge}
                </div>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-black tracking-tight shrink-0 ${status.class}">${status.label}</span>
            </div>
            <div class="flex items-start gap-1 mb-1">
                <h3 class="font-black text-slate-900 dark:text-white min-w-0 leading-tight line-clamp-2" title="${name}">${name}</h3>
                ${linkIconHtml.replace('shrink-0', 'shrink-0 mt-1')}
            </div>
            ${headline ? `<p class="text-[10px] text-ksu dark:text-blue-400 font-bold line-clamp-1 mb-2">${headline}</p>` : ''}

            <div class="mt-auto pt-2 border-t border-slate-50 dark:border-slate-700/50">
                <div class="flex items-center justify-between gap-2 text-[10px] sm:text-[11px]">
                    <div class="flex items-center gap-1 text-slate-500 dark:text-slate-400 min-w-0">
                        <i class="bi bi-geo-alt shrink-0"></i>
                        <span class="truncate">${location}</span>
                    </div>
                    <div class="flex items-center gap-1 font-bold text-slate-700 dark:text-slate-300 shrink-0">
                        <i class="bi bi-clock shrink-0 text-ksu dark:text-blue-400"></i>
                        <span>${startTime}～${endTime}</span>
                    </div>
                </div>
            </div>

            ${note ? `<div class="mt-2 p-1.5 bg-slate-50 dark:bg-slate-900/50 rounded text-[10px] text-slate-500 dark:text-slate-400 leading-relaxed border border-slate-100 dark:border-slate-800">${note}</div>` : ''}
            ${linkHtml}
        </div>`;
    } else {
        html = `
        <div id="card-${id}" data-location="${location}" class="group relative flex flex-col bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 p-4 shadow-sm transition-all duration-200 ${hoverClass}">
            <div class="flex justify-between items-start mb-2 gap-2">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-400 uppercase tracking-wider shrink-0">${category}</span>
                    ${temporaryBadge}
                    <h3 class="font-black text-slate-900 dark:text-white truncate" title="${name}">${name}</h3>
                    ${linkIconHtml}
                </div>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-black tracking-tight shrink-0 ${status.class}">${status.label}</span>
            </div>
            ${headline ? `<p class="text-[10px] text-ksu dark:text-blue-400 font-bold mb-2 truncate">${headline}</p>` : ''}
            <div class="flex items-center justify-between gap-4 text-[11px] mt-auto">
                <div class="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 min-w-0">
                    <i class="bi bi-geo-alt shrink-0"></i>
                    <span class="truncate">${location}</span>
                </div>
                <div class="flex items-center gap-1.5 font-bold text-slate-700 dark:text-slate-300 shrink-0">
                    <i class="bi bi-clock shrink-0 text-ksu dark:text-blue-400"></i>
                    <span>${startTime}～${endTime}</span>
                </div>
            </div>
            ${note ? `<div class="mt-2 text-[10px] text-slate-400 dark:text-slate-500 line-clamp-1 italic">${note}</div>` : ''}
            ${linkHtml}
        </div>`;
    }
    return html;
}

/**
 * 店舗の一覧を描画する。
 * @param {Function} [onRendered] - DOM を作り終えたあとに同期的に実行するコールバック
 */
function render(onRendered) {
    if (!currentData) return;
    const grid = document.getElementById('shop-grid');
    if (!grid) return;
    grid.innerHTML = '';

    let allShops = currentData.facilities;
    const targetDateStr = getTargetDateStr();

    // 絞り込みと並び替えで使う、店舗の営業状態のラベル
    const getLabel = (s) => getShopStatus(s.start_time, s.end_time, targetDateStr).label;

    // 1. 絞り込む
    allShops = allShops.filter(s => Filter.match(s, getLabel(s), LABEL_NOW_OPEN));

    // 2. 並べる
    allShops = Sort.sort(allShops, getLabel, LABEL_NOW_OPEN);

    renderedCardIds = allShops.map(shop => 'card-' + shop.id);
    if (allShops.length === 0) {
        grid.innerHTML = '<div class="col-span-full text-center text-slate-400 py-12 font-medium bg-white dark:bg-slate-800 rounded-xl border border-dashed border-slate-200 dark:border-slate-700">条件に一致する店舗がありません</div>';
        if (onRendered) onRendered();
        return;
    }

    allShops.forEach(shop => {
        const status = getShopStatus(shop.start_time, shop.end_time, targetDateStr);
        grid.insertAdjacentHTML('beforeend', buildCardHtml(shop, status, currentView));
    });

    if (onRendered) onRendered();
}

/**
 * 表示中のすべての店舗の営業状態をつないだ文字列を返す。
 * 絞り込みで隠れている店舗も含める。「営業中のみ表示」で、隠れていた店舗が営業中になれば表示し直すためである。
 * @returns {string}
 */
function shopStatusSignature() {
    const targetDateStr = getTargetDateStr();
    return currentData.facilities
        .map(s => getShopStatus(s.start_time, s.end_time, targetDateStr).label)
        .join('|');
}

/**
 * ページを開いたままにしても、営業状態の表示が今の時刻に合うようにする。
 * 営業状態は、取得済みの開店・閉店の時刻と今の時刻だけで決まるので、API は読み直さない。
 * 分が変わるたびと、タブが前面に戻ったときに判定し直し、前回の描画から変わったときだけ描き直す。
 * 変わるのは開店と閉店の時刻だけなので、読んでいる途中にカードの並びが毎分動くことはない。
 * @param {Function} rerender - 一覧を描き直す関数。絞り込みや並び替えのときと同じものを渡す
 */
function startShopStatusRefresh(rerender) {
    let renderedSignature = shopStatusSignature();
    const refresh = () => {
        const signature = shopStatusSignature();
        if (signature === renderedSignature) return;
        renderedSignature = signature;
        rerender();
    };

    // 日本時間と UTC の差はちょうど9時間なので、Date.now() の分の切れ目は日本時間の分の切れ目と一致する。
    // 開店や閉店の時刻になったらすぐに変わるよう、分の切れ目の少しあとに判定する。
    const scheduleNext = () => {
        setTimeout(() => {
            refresh();
            scheduleNext();
        }, 60000 - (Date.now() % 60000) + 100);
    };
    scheduleNext();

    // 後ろにあるタブではタイマーが間引かれるので、前面に戻ったときにすぐ合わせる。
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refresh();
    });
}

/**
 * 情報元のモーダルに、取得元へのリンクを並べる。
 * @param {Array<{name: string, url: string}>} sources - 表示中の日付の sources（日ごとの API）
 * @param {Array<{name: string, last_modified: ?string}>} statusSources - /api/status の sources。PDF の日付を引くのに使う
 */
function renderProvenance(sources, statusSources) {
    const sourceLinks = document.getElementById('source-links');
    if (!sourceLinks) return;

    let html = '';

    // 1. 大学の学食・施設情報のページ
    html += `
        <a href="https://www.kyoto-su.ac.jp/campus/welfare/" class="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-sm text-slate-600 dark:text-slate-300 transition-colors" target="_blank">
            <i class="bi bi-info-circle text-ksu dark:text-blue-400"></i>
            <span class="flex-1 truncate">学食・施設情報（京都産業大学）</span>
            <i class="bi bi-box-arrow-up-right text-[10px]"></i>
        </a>
    `;

    // 2. キッチンカーの出店予定のページ
    html += `
        <a href="https://schedule.mellow.jp/ss_web/markets/KqTl8N" class="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-sm text-slate-600 dark:text-slate-300 transition-colors" target="_blank">
            <i class="bi bi-truck text-ksu dark:text-blue-400"></i>
            <span class="flex-1 truncate">キッチンカー営業情報（Mellow）</span>
            <i class="bi bi-box-arrow-up-right text-[10px]"></i>
        </a>
    `;

    // 3. その日の食堂の営業カレンダー（PDF）
    if (sources && sources.length > 0) {
        html += sources.map(s => {
            const info = (statusSources || []).find(g => g.name === s.name);
            const modified = info && info.last_modified
                ? new Date(info.last_modified).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric' })
                : '';
            return `
            <a href="${escapeHtml(s.url)}" class="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 text-sm text-slate-600 dark:text-slate-300 transition-colors" target="_blank">
                <i class="bi bi-file-pdf text-red-500"></i>
                <span class="flex-1 min-w-0">
                    <span class="block truncate">学食営業カレンダー（${escapeHtml(s.name)}）</span>
                    ${modified ? `<span class="block text-xs text-slate-400 dark:text-slate-500">大学サイトでの更新：${escapeHtml(modified)}</span>` : ''}
                </span>
                <i class="bi bi-box-arrow-up-right text-[10px]"></i>
            </a>
        `;
        }).join('');
    }

    sourceLinks.innerHTML = html;
}

// --- テーマの切り替え ---
// テーマの最初の適用（<html> に dark クラスを付ける処理）は theme.js が <head> で行う。
// ここでは、ボタンのアイコンの切り替えと、クリック時の処理だけを行う。
const themeBtn = document.getElementById('btn-theme');
if (themeBtn) {
    const isDark = () => document.documentElement.classList.contains('dark');
    const updateIcon = () => {
        const icon = themeBtn.querySelector('i');
        if (icon) {
            icon.className = isDark() ? 'bi bi-sun-fill' : 'bi bi-moon-fill';
        }
    };
    updateIcon();
    themeBtn.onclick = () => {
        const theme = isDark() ? 'light' : 'dark';
        document.documentElement.classList.toggle('dark', theme === 'dark');
        localStorage.setItem('theme', theme);
        updateIcon();
    };
}

// --- 再読み込みのボタン ---
// ヘッダーとスマートフォンの操作バーに1つずつある
document.querySelectorAll('[data-action="reload"]').forEach(btn => btn.addEventListener('click', reloadPage));

// --- マップ ---
const IMAGE_WIDTH = 1019, IMAGE_HEIGHT = 747;
// 強調表示で、対象外のカードとマップの画像を薄くするクラス。style を直接書き換えず、クラスの付け外しで表す。
const DIMMED_CARD_CLASS = 'opacity-30';
const DIMMED_MAP_CLASS = 'opacity-50';
function updateOverlay() {
    if (!master) return;
    const img = document.querySelector('#map-wrapper img');
    if (!img || img.naturalWidth === 0) return;
    const scaleX = img.clientWidth / IMAGE_WIDTH, scaleY = img.clientHeight / IMAGE_HEIGHT;
    Object.entries(master.buildings).forEach(([id, b]) => {
        const div = document.getElementById('area-' + id);
        if (div) {
            div.style.left = (b.area.x1 * scaleX) + 'px';
            div.style.top = (b.area.y1 * scaleY) + 'px';
            div.style.width = ((b.area.x2 - b.area.x1) * scaleX) + 'px';
            div.style.height = ((b.area.y2 - b.area.y1) * scaleY) + 'px';
        }
    });
}

const CARD_SELECTOR = '[id^="card-"]';
const HIGHLIGHTED_CARD_CLASSES = ['ring-2', 'ring-ksu', 'dark:ring-blue-500'];
// 場所がこの値の施設（キッチンカー）は、ピロティの建物に対応づける
const KITCHEN_CAR_LOCATION = '大学内指定場所';
const KITCHEN_CAR_BUILDING = 'pilotis';

/**
 * 場所が建物の名前で始まるなら、その建物の id を返す（例：「並楽館前」→ heirakukan）。
 * マスターに載っていない臨時の店舗を、場所の書き方から建物に対応づけるために使う。
 * 名前が長い建物を先に調べ、一部が重なる名前でも取り違えないようにする。
 */
function findBuildingByLocation(location) {
    const ids = Object.keys(master.buildings).sort((a, b) => master.buildings[b].name.length - master.buildings[a].name.length);
    return ids.find(k => location.startsWith(master.buildings[k].name)) || null;
}

/** カードの施設がある建物の id を返す。マップ外なら null。 */
function findBuildingOfCard(card) {
    const shopId = card.id.replace('card-', '');
    const buildingId = Object.keys(master.buildings).find(k => master.buildings[k].shops.includes(shopId));
    if (buildingId) return buildingId;
    if (card.dataset.location === KITCHEN_CAR_LOCATION) return KITCHEN_CAR_BUILDING;
    return findBuildingByLocation(card.dataset.location);
}

// delegateHover() で登録した、カーソルが入った・出たときの処理の一覧
const hoverTargets = [];

/**
 * container の中の selector に合う要素に、カーソルが入った・出たときの処理を登録する。
 * 要素ごとにイベントを設定せず、document の mouseover でカーソルの下の要素が変わったかを判定する。
 * mouseout には頼らない。カーソルの下の要素が描き直しで取り除かれると、その要素の mouseout は
 * document まで届かず、離れたことを検知できなくなるためである。
 */
function delegateHover(container, selector, onEnter, onLeave) {
    hoverTargets.push({ container, selector, onEnter, onLeave, active: null });
}

function updateHover(target) {
    const next = hoverTargets.map(h => {
        const el = target && h.container.contains(target) ? target.closest(h.selector) : null;
        return el && h.container.contains(el) ? el : null;
    });
    // 離れた処理をすべて済ませてから、入った処理を行う。
    // カードから建物へ移ったときに、カードの強調の解除が建物の強調を消さないようにするため。
    hoverTargets.forEach((h, i) => {
        if (h.active && h.active !== next[i]) h.onLeave(h.active);
    });
    hoverTargets.forEach((h, i) => {
        if (next[i] && next[i] !== h.active) h.onEnter(next[i]);
        h.active = next[i];
    });
}

document.addEventListener('mouseover', e => updateHover(e.target));
// ウィンドウの外に出たときは、どの要素からも離れたものとする
document.addEventListener('mouseout', e => { if (!e.relatedTarget) updateHover(null); });

/** 建物の施設のカードを強調して一覧の先頭に移し、ほかのカードを薄くする。 */
function highlightBuilding(buildingId, shopGrid) {
    const cards = Array.from(shopGrid.querySelectorAll(CARD_SELECTOR));
    const matched = cards.filter(card => findBuildingOfCard(card) === buildingId);
    cards.forEach(card => {
        const isMatch = matched.includes(card);
        card.classList.toggle(DIMMED_CARD_CLASS, !isMatch);
        HIGHLIGHTED_CARD_CLASSES.forEach(c => card.classList.toggle(c, isMatch));
    });
    // 先頭に移すときは後ろから順に入れ、強調したカードどうしの並び順を保つ
    matched.reverse().forEach(card => shopGrid.prepend(card));
}

/** 建物の強調を解除し、カードを描画したときの並び順に戻す。一覧は描き直さない。 */
function clearBuildingHighlight(shopGrid) {
    shopGrid.querySelectorAll(CARD_SELECTOR).forEach(card => {
        card.classList.remove(DIMMED_CARD_CLASS, ...HIGHLIGHTED_CARD_CLASSES);
    });
    renderedCardIds.forEach(id => {
        const card = document.getElementById(id);
        if (card) shopGrid.appendChild(card);
    });
}

/** カードの施設の建物を強調する。マップ外なら、マップを薄くしてその旨を表示する。 */
function highlightCard(card, shopGrid) {
    const buildingId = findBuildingOfCard(card);
    const feedbackOverlay = document.getElementById('map-feedback-overlay');
    const mapImg = document.querySelector('#map-wrapper img');
    if (buildingId) {
        document.getElementById('area-' + buildingId)?.classList.add('highlighted');
        if (feedbackOverlay) feedbackOverlay.classList.add('hidden');
        if (mapImg) mapImg.classList.remove(DIMMED_MAP_CLASS);
    } else {
        if (feedbackOverlay) {
            feedbackOverlay.classList.remove('hidden');
            feedbackOverlay.classList.add('flex');
        }
        if (mapImg) mapImg.classList.add(DIMMED_MAP_CLASS);
    }
    shopGrid.querySelectorAll(CARD_SELECTOR).forEach(c => c.classList.toggle(DIMMED_CARD_CLASS, c !== card));
}

/** カードの強調を解除する。 */
function clearCardHighlight(shopGrid, overlay) {
    overlay.querySelectorAll('.building-area').forEach(area => area.classList.remove('highlighted'));
    const feedbackOverlay = document.getElementById('map-feedback-overlay');
    const mapImg = document.querySelector('#map-wrapper img');
    if (feedbackOverlay) {
        feedbackOverlay.classList.add('hidden');
        feedbackOverlay.classList.remove('flex');
    }
    if (mapImg) mapImg.classList.remove(DIMMED_MAP_CLASS);
    shopGrid.querySelectorAll(CARD_SELECTOR).forEach(c => c.classList.remove(DIMMED_CARD_CLASS));
}

// 最後に分かっているカーソルの位置（ビューポート座標）。ウィンドウの外に出たら null にする。
// 描き直した直後はブラウザが :hover を更新していないため、カーソルの下の要素はこの位置から求める。
let lastPointer = null;
document.addEventListener('mousemove', e => { lastPointer = { x: e.clientX, y: e.clientY }; });
document.addEventListener('mouseout', e => { if (!e.relatedTarget) lastPointer = null; });

/**
 * 一覧を描き直したあと、強調の状態をカーソルの位置に合わせ直す。
 * カードは作り直されているので、古いカードに対する強調（建物の強調やマップの薄さ）を解除してから、
 * カーソルが建物かカードの上にあれば、新しいカードに対して強調し直す。
 */
function syncMapHighlight() {
    const overlay = document.getElementById('overlay');
    const shopGrid = document.getElementById('shop-grid');
    if (!overlay || !shopGrid || !master) return;
    clearCardHighlight(shopGrid, overlay);
    const pointed = lastPointer && document.elementFromPoint(lastPointer.x, lastPointer.y);
    const hoveredArea = pointed && overlay.contains(pointed) ? pointed.closest('.building-area') : null;
    const hoveredCard = pointed && shopGrid.contains(pointed) ? pointed.closest(CARD_SELECTOR) : null;
    if (hoveredArea) {
        highlightBuilding(hoveredArea.id.replace('area-', ''), shopGrid);
    } else if (hoveredCard) {
        highlightCard(hoveredCard, shopGrid);
    }
}

/** マップの建物の範囲を作り、一覧とマップの連動を登録する。一度だけ呼ぶ。 */
function initMapInteractions() {
    const overlay = document.getElementById('overlay');
    const shopGrid = document.getElementById('shop-grid');
    if (!overlay || !shopGrid || !master) return;

    overlay.innerHTML = '';
    Object.keys(master.buildings).forEach(id => {
        const div = document.createElement('div');
        div.className = 'building-area';
        div.id = 'area-' + id;
        overlay.appendChild(div);
    });

    delegateHover(overlay, '.building-area',
        area => highlightBuilding(area.id.replace('area-', ''), shopGrid),
        () => clearBuildingHighlight(shopGrid));
    delegateHover(shopGrid, CARD_SELECTOR,
        card => highlightCard(card, shopGrid),
        () => clearCardHighlight(shopGrid, overlay));
    updateOverlay();
}

window.addEventListener('resize', updateOverlay);
document.querySelector('#map-wrapper img')?.addEventListener('load', updateOverlay);

// --- 初期化 ---
const targetDateStr = getTargetDateStr();
document.querySelectorAll('nav a').forEach(a => {
    const url = new URL(a.href, window.location.origin);
    if (url.origin !== window.location.origin) return;
    url.searchParams.set('date', targetDateStr);
    a.href = url.toString();

    const href = a.getAttribute('href').replace(/\/$/, '');
    const isHome = href === '' || href === `${BASE_PATH}`;
    const isMatch = (isHome && !isMapPage) ||
                    (href.endsWith('/map') && isMapPage);

    if (isMatch) a.classList.add('bg-slate-100', 'dark:bg-slate-800', 'text-ksu', 'dark:text-blue-400');
});

const dateSelector = document.getElementById('date-selector');
const dateInput = document.getElementById('datepicker-input');

if (dateSelector && dateInput && typeof flatpickr === 'function') {
    const fp = flatpickr(dateInput, {
        locale: 'ja',
        dateFormat: 'Y-m-d',
        defaultDate: targetDateStr,
        disableMobile: true, // iPhoneのキーボードや標準入力を出さない
        positionElement: dateSelector, // カレンダーを div の位置に出す
        onChange: (selectedDates, dateStr) => {
            if (dateStr) window.location.search = "date=" + dateStr;
        }
    });

    // 日付の div 全体のどこをクリックしてもカレンダーを開く
    dateSelector.addEventListener('click', (e) => {
        e.preventDefault();
        fp.open();
    });
}

document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('shop-grid')) fetchData();
});
