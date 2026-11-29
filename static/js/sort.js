/**
 * 店舗の並び替えを扱う。選んだ並び順は localStorage に保存する。
 */

const Sort = {
    current: 'status',
    // カテゴリ順で並べるときの順序。表示フィルタのカテゴリの一覧と同じ順にする
    categoryOrder: [],

    /**
     * 並び順を localStorage から読む。
     */
    load() {
        // 旧キーに保存された値を、新しいキーへ引き継ぐ
        const legacy = localStorage.getItem('ksu-harapeco-sort');
        if (localStorage.getItem('welfare-time-sort') === null && legacy !== null) {
            localStorage.setItem('welfare-time-sort', legacy);
            localStorage.removeItem('ksu-harapeco-sort');
        }
        this.current = localStorage.getItem('welfare-time-sort') || 'status';
    },

    /**
     * 並び順を localStorage に保存する。
     */
    save() {
        localStorage.setItem('welfare-time-sort', this.current);
    },

    /**
     * 並び替えのモーダルのラジオボタンを準備する。
     * @param {Function} onUpdate - 並び順が変わったときに呼ぶ関数
     * @param {Array<string>} categories - カテゴリの名前（表示する順）
     */
    initUI(onUpdate, categories = []) {
        this.categoryOrder = categories;
        document.querySelectorAll('.sort-radio').forEach(radio => {
            if (radio.value === this.current) radio.checked = true;
            radio.addEventListener('change', (e) => {
                this.current = e.target.value;
                this.save();
                onUpdate();
            });
        });
    },

    /**
     * 店舗の配列を、選んだ並び順に並べた新しい配列を返す。
     * @param {Array} shops 
     * @param {Function} getStatusLabel - 店舗の営業状態のラベルを返す関数
     * @param {string} openLabel - 営業中を表すラベル
     * @returns {Array} 並べた店舗の配列
     */
    sort(shops, getStatusLabel, openLabel) {
        return [...shops].sort((a, b) => {
            if (this.current === 'status') {
                const aOpen = getStatusLabel(a) === openLabel;
                const bOpen = getStatusLabel(b) === openLabel;
                if (aOpen !== bOpen) return aOpen ? -1 : 1;
                return a.name.localeCompare(b.name, 'ja');
            } else if (this.current === 'name') {
                return a.name.localeCompare(b.name, 'ja');
            } else if (this.current === 'location') {
                return a.location.localeCompare(b.location, 'ja') || a.name.localeCompare(b.name, 'ja');
            } else if (this.current === 'category') {
                return this.categoryRank(a) - this.categoryRank(b) || a.name.localeCompare(b.name, 'ja');
            }
            return 0;
        });
    },

    /**
     * 店舗のカテゴリが categoryOrder の何番目かを返す。一覧にないカテゴリは最後にする。
     * @param {Object} shop
     * @returns {number}
     */
    categoryRank(shop) {
        const index = this.categoryOrder.indexOf(shop.category);
        return index === -1 ? this.categoryOrder.length : index;
    }
};
