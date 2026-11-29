/**
 * 表示の絞り込み（カテゴリと、営業中のみ）を扱う。状態は localStorage に保存する。
 */

const Filter = {
    state: {
        categories: [], // 表示するカテゴリの名前
        openOnly: false
    },

    /**
     * 絞り込みの状態を localStorage から読む。
     */
    load() {
        const saved = localStorage.getItem('welfare-time-filter-state');
        if (saved) {
            try {
                this.state = JSON.parse(saved);
            } catch (e) {
                console.error('Failed to parse filter state', e);
            }
        }
    },

    /**
     * 絞り込みの状態を localStorage に保存する。
     */
    save() {
        localStorage.setItem('welfare-time-filter-state', JSON.stringify(this.state));
    },

    /**
     * 絞り込みのモーダルの中身を作る。
     * @param {Array} allCategories - すべてのカテゴリの名前
     * @param {Function} onUpdate - 絞り込みが変わったときに呼ぶ関数
     */
    initUI(allCategories, onUpdate) {
        const body = document.getElementById('filter-options-body');
        if (!body) return;
        body.innerHTML = '';

        // 選んだカテゴリが1つもないとき（初めて開いたときなど）は、すべてを選ぶ
        if (this.state.categories.length === 0) {
            this.state.categories = [...allCategories];
        }

        // 1. 営業中のみ表示する
        const divOpen = document.createElement('div');
        divOpen.className = 'flex items-center gap-3 p-3 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700/50 cursor-pointer transition-colors border-b border-slate-100 dark:border-slate-700 mb-2';
        divOpen.innerHTML = `
            <input class="w-4 h-4 text-ksu border-slate-300 rounded focus:ring-ksu dark:border-slate-600 dark:bg-slate-700 filter-checkbox" type="checkbox" id="filter-open" ${this.state.openOnly ? 'checked' : ''}>
            <label class="text-sm font-bold text-slate-700 dark:text-slate-200 cursor-pointer flex-1" for="filter-open">営業中のみ表示</label>`;
        body.appendChild(divOpen);
        
        divOpen.querySelector('input').addEventListener('change', (e) => {
            this.state.openOnly = e.target.checked;
            this.save();
            onUpdate();
        });

        // 2. カテゴリごとのチェックボックス
        allCategories.forEach(cat => {
            const isChecked = this.state.categories.includes(cat);
            const div = document.createElement('div');
            div.className = 'flex items-center gap-3 p-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700/50 cursor-pointer transition-colors';
            div.innerHTML = `
                <input class="w-4 h-4 text-ksu border-slate-300 rounded focus:ring-ksu dark:border-slate-600 dark:bg-slate-700 filter-checkbox" type="checkbox" value="${escapeHtml(cat)}" id="filter-${escapeHtml(cat)}" ${isChecked ? 'checked' : ''}>
                <label class="text-sm text-slate-600 dark:text-slate-300 cursor-pointer flex-1" for="filter-${escapeHtml(cat)}">${escapeHtml(cat)}</label>`;
            body.appendChild(div);
            
            div.querySelector('input').addEventListener('change', (e) => {
                if (e.target.checked) {
                    if (!this.state.categories.includes(cat)) this.state.categories.push(cat);
                } else {
                    this.state.categories = this.state.categories.filter(c => c !== cat);
                }
                this.save();
                onUpdate();
            });
        });

        // 3. リセットのボタン
        const resetBtn = document.getElementById('reset-filter');
        if (resetBtn) {
            resetBtn.onclick = () => {
                this.state.categories = [...allCategories];
                this.state.openOnly = false;
                this.save();
                // チェックボックスを作り直してから、表示を更新する
                this.initUI(allCategories, onUpdate);
                onUpdate();
            };
        }
    },

    /**
     * 店舗が絞り込みの条件に合うかを返す。
     * @param {Object} shop 
     * @param {string} statusLabel - 店舗の今の営業状態のラベル
     * @param {string} openLabel - 営業中を表すラベル
     * @returns {boolean}
     */
    match(shop, statusLabel, openLabel) {
        const isCategoryMatch = this.state.categories.includes(shop.category || '店舗');
        const isOpenMatch = !this.state.openOnly || statusLabel === openLabel;
        return isCategoryMatch && isOpenMatch;
    }
};
