import json
import os
import argparse
import re
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
import normalize

# 日時はすべて日本時間で扱う
JST = timezone(timedelta(hours=9), "JST")

def load_json(path):
    if not os.path.exists(path):
        return {}
    with open(path, "r", encoding="utf-8") as f:
        try:
            return json.load(f)
        except json.JSONDecodeError:
            return {}

def save_json(data, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)

def load_master(master_path):
    """マスターデータを読み、店舗を引くための辞書を作る。

    食堂の PDF には店舗の ID がないので、食堂は（名前, 場所）の組で引く。
    キッチンカーは名前だけで引く。
    """
    master_raw = load_json(master_path)
    if not master_raw:
        master_raw = {"facilities": [], "kitchen_cars": []}

    facilities = master_raw.get("facilities", [])

    cafeteria_master_map = {}
    for c in facilities:
        key = (normalize.squash_name(c["name"]), normalize.squash_field(c["location"]))
        cafeteria_master_map[key] = c

    kitchen_car_master_map = {}
    kc_list = master_raw.get("kitchen_cars", []) + [f for f in facilities if f.get("category") == "キッチンカー"]
    for k in kc_list:
        key = normalize.squash_name(k["name"])
        kitchen_car_master_map[key] = k

    return cafeteria_master_map, kitchen_car_master_map, facilities

def merge_kitchen_car_archive(past_archive, scraped, today_str):
    """アーカイブと、取得したばかりのキッチンカーの出店情報を合わせる。引数は変更しない。

    今日より前のエントリは凍結する。取得元のサイトは過去の情報をすぐに消すので、
    実際に何があったかの記録はアーカイブにしか残らないからである。
    今日以降のエントリは取得した内容で置き換え、出店の取りやめや時間の変更を反映する。
    今日のエントリは、明日になると凍結される。
    """
    frozen_past = [d for d in past_archive if d["date"] < today_str]
    # 取得した内容に過去のエントリが含まれることがある（実行されなかった日のあとなど）。
    # 捨てずにアーカイブに加える。同じ (id, date) は、アーカイブにあるほうを優先する。
    frozen_past += [d for d in scraped if d["date"] < today_str]
    if scraped:
        upcoming = [d for d in scraped if d["date"] >= today_str]
    else:
        # 0件のときは取得に失敗した可能性が高いので、アーカイブをそのまま使う。
        upcoming = [d for d in past_archive if d["date"] >= today_str]

    merged = []
    seen = set()
    for d in frozen_past + upcoming:
        key = (d["id"], d["date"])
        if key not in seen:
            merged.append(d)
            seen.add(key)
    return merged

def get_or_create_date(schedule_map, date_str):
    if date_str not in schedule_map:
        schedule_map[date_str] = {
            "date": date_str,
            "timezone": "JST",
            "facilities": [],
            "sources": []
        }
    return schedule_map[date_str]

def add_cafeteria_schedules(schedule_map, cafeteria_dir, cafeteria_master_map, base_url):
    """PDF から読んだ食堂のエントリを加える。店舗の ID はマスターから引く。

    マスターで引けなかった店舗を、（名前, 場所）をキーにした辞書で返す。
    その日の情報を失わないよう、引けなかった店舗にも ID を作ってエントリを加える。
    呼び出し側は、実行全体を失敗させずに、引けなかった店舗を報告する。
    """
    unresolved = {}
    for p in Path(cafeteria_dir).glob("*.json"):
        # {YYYY_MM}.json の取得元は daily/{YYYY_MM}.pdf である
        source_filename = p.name.replace(".json", ".pdf")

        entries = load_json(str(p))
        if not isinstance(entries, list):
            continue

        for s in entries:
            day_data = get_or_create_date(schedule_map, s["date"])

            # 取得元の PDF を、その日の sources に絶対URLで加える
            source_entry = {"name": source_filename, "url": f"{base_url}/daily/{source_filename}"}
            if source_entry not in day_data["sources"]:
                day_data["sources"].append(source_entry)

            norm_name = normalize.squash_name(s["name"])
            norm_loc = normalize.squash_field(s["location"])
            m_info = cafeteria_master_map.get((norm_name, norm_loc))

            if not m_info:
                record = unresolved.setdefault((norm_name, norm_loc), {"dates": [], "sources": set(), "hints": set()})
                record["dates"].append(s["date"])
                record["sources"].add(source_filename)
                # 名前が似ている店舗を、マスターを直すときのヒントとして集める
                record["hints"].update(m["id"] for k, m in cafeteria_master_map.items()
                                       if norm_name in k[0] or k[0] in norm_name)
                shop_id = normalize.slugify(f"MISSING-{norm_name}-{norm_loc}")
            else:
                shop_id = m_info["id"]

            day_data["facilities"].append({
                "id": shop_id,
                "name": s["name"],
                "location": s["location"],
                "category": m_info.get("category", "食堂") if m_info else "食堂",
                "url": m_info.get("url", "") if m_info else "",
                "google_map": m_info.get("google_map", "") if m_info else "",
                "image_url": m_info.get("image_url", "") if m_info else "",
                "headline": m_info.get("headline", "") if m_info else "",
                "start_time": s["start_time"],
                "end_time": s["end_time"],
                "business_hours": s["business_hours"],
                "note": s["note"]
            })

    return unresolved

def report_unresolved_shops(unresolved):
    """マスターにない店舗を報告する。知らせるだけで、実行は失敗させない。

    ここで失敗させると、店舗が1つ改名されただけで毎朝の更新がすべて止まる。
    そのため、データの更新は続け、直すべきことを管理者に知らせる。
    """
    if not unresolved:
        return

    print(f"\n!!! MAJOR ERROR: {len(unresolved)} shop(s) not found in master data:")
    for (name, location), record in sorted(unresolved.items()):
        dates = sorted(record["dates"])
        print(f"  - Name='{name}', Location='{location}'"
              f" ({len(dates)} entries, {dates[0]} - {dates[-1]}, source: {', '.join(sorted(record['sources']))})")
        if record["hints"]:
            print(f"    Hint: Found similar names in master data: {', '.join(sorted(record['hints']))}")

    # GitHub Actions では注釈として表示する。ジョブは失敗させない。
    if os.environ.get("GITHUB_ACTIONS") == "true":
        shops = ", ".join(f"{name}（{location}）" for name, location in sorted(unresolved))
        print(f"::warning title=マスターに未登録の店舗::{len(unresolved)}件: {shops}"
              f" / scripts/facilities.json に追加してください。未登録のままだと missing- で始まるIDで公開されます。")

def add_kitchen_car_schedules(schedule_map, kitchen_car_schedules, kitchen_car_master_map):
    """アーカイブにあるキッチンカーのエントリを加える。"""
    for s in kitchen_car_schedules:
        day_data = get_or_create_date(schedule_map, s["date"])
        norm_name = normalize.squash_name(s["name"])
        m_info = kitchen_car_master_map.get(norm_name)
        target_url = s.get("url", "") or (m_info.get("url", "") if m_info else "")

        # キッチンカーは、マスターになくてもエラーにしない。
        # ID は、マスターの ID、URL の最後の部分、名前から作った文字列の順に選ぶ。
        if m_info and "id" in m_info:
            shop_id = m_info["id"]
        elif target_url:
            shop_id = normalize.get_id_from_url(target_url, s["name"])
        else:
            shop_id = normalize.slugify(norm_name)

        day_data["facilities"].append({
            "id": shop_id,
            "name": s["name"],
            "url": target_url,
            "image_url": m_info.get("image_url", "") if m_info else "",
            "headline": s.get("headline", "") or (m_info.get("headline", "") if m_info else ""),
            "location": s.get("location") or "大学内指定場所",
            "google_map": "",
            "category": "キッチンカー",
            "start_time": s.get("start_time", "00:00"),
            "end_time": s.get("end_time", "00:00"),
            "business_hours": s.get("business_hours", ""),
            "note": ""
        })

EXTRA_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*$")
EXTRA_TIME_PATTERN = re.compile(r"^\d{1,2}:\d{2}$")
EXTRA_TEXT_FIELDS = ("name", "location", "category", "headline", "url", "note")

def to_minutes(hhmm):
    hours, minutes = hhmm.split(":")
    return int(hours) * 60 + int(minutes)

def validate_extra_entry(raw):
    """data/extra/*.json の1件を検査して整える。(エントリ, エラー) の組を返す。"""
    if not isinstance(raw, dict):
        return None, "エントリがオブジェクトではありません"

    for key in ("id", "name", "date", "location", "start_time", "end_time"):
        if not isinstance(raw.get(key), str) or not raw[key].strip():
            return None, f"必須の項目 '{key}' がありません"

    for key in EXTRA_TEXT_FIELDS + ("business_hours",):
        value = raw.get(key, "")
        if not isinstance(value, str):
            return None, f"項目 '{key}' が文字列ではありません"
        # カードは innerHTML で組み立てるため、タグになりうる文字は受け付けない
        if "<" in value or ">" in value:
            return None, f"項目 '{key}' に < または > は使えません"

    if not EXTRA_ID_PATTERN.match(raw["id"]):
        return None, f"id '{raw['id']}' は半角英小文字・数字・ハイフンだけで書いてください"
    try:
        datetime.strptime(raw["date"], "%Y-%m-%d")
    except ValueError:
        return None, f"date '{raw['date']}' は YYYY-MM-DD の形式ではありません"
    for key in ("start_time", "end_time"):
        if not EXTRA_TIME_PATTERN.match(raw[key]):
            return None, f"{key} '{raw[key]}' は HH:MM の形式ではありません"
    if to_minutes(raw["start_time"]) >= to_minutes(raw["end_time"]):
        return None, f"end_time '{raw['end_time']}' は start_time '{raw['start_time']}' より後にしてください"
    url = raw.get("url", "")
    if url and not re.match(r"^https?://", url):
        return None, "url は http:// または https:// で始めてください"

    entry = {
        "id": raw["id"],
        "name": normalize.squash_name(raw["name"]),
        "url": url,
        "image_url": "",
        "headline": raw.get("headline", ""),
        "location": normalize.squash_field(raw["location"]),
        "google_map": "",
        "category": raw.get("category") or "ショップ",
        "start_time": raw["start_time"],
        "end_time": raw["end_time"],
        "business_hours": raw.get("business_hours") or f"{raw['start_time']}～{raw['end_time']}",
        "note": raw.get("note", ""),
        "temporary": True,
    }
    return (raw["date"], entry), None

def load_extra_schedules(extra_dir):
    """data/extra/*.json を読む。大学の管理外の店舗や、臨時に出店する店舗のデータである。

    各ファイルは、1日分のエントリの配列である。ファイルは名前の順に読むので、
    同じ (id, date) は後のファイルのものが優先される。壊れたファイルやエントリは
    読み飛ばして報告し、毎朝の更新は止めない。

    (日付, エントリ) の組の一覧と、見つかった問題の一覧を返す。
    """
    entries, problems = [], []
    if not extra_dir or not os.path.isdir(extra_dir):
        return entries, problems

    for path in sorted(Path(extra_dir).glob("*.json")):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw_entries = json.load(f)
        except (OSError, json.JSONDecodeError) as e:
            problems.append((path.name, f"読み込めません: {e}"))
            continue
        if not isinstance(raw_entries, list):
            problems.append((path.name, "最上位が配列ではありません"))
            continue
        for i, raw in enumerate(raw_entries, start=1):
            parsed, error = validate_extra_entry(raw)
            if error:
                problems.append((f"{path.name} の {i} 件目", error))
            else:
                entries.append(parsed)
    return entries, problems

def report_extra_problems(problems):
    """読み飛ばした臨時店舗のエントリを報告する。知らせるだけで、実行は失敗させない。"""
    if not problems:
        return
    print(f"\n!!! {len(problems)} problem(s) in data/extra, skipped:")
    for where, message in problems:
        print(f"  - {where}: {message}")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        detail = " / ".join(f"{where}: {message}" for where, message in problems)
        print(f"::warning title=臨時店舗のJSONに問題があります::{len(problems)}件を読み飛ばしました: {detail}")

def add_extra_schedules(schedule_map, extra_entries):
    """臨時店舗を加える。同じ (id, date) のエントリがすでにあれば置き換える。"""
    for date_str, entry in extra_entries:
        day_data = get_or_create_date(schedule_map, date_str)
        day_data["facilities"] = [f for f in day_data["facilities"] if f["id"] != entry["id"]]
        day_data["facilities"].append(dict(entry))

def fill_date_gaps(schedule_map):
    """最初の日付から最後の日付までの間で、抜けている日を空のエントリで埋める。"""
    if not schedule_map:
        return
    all_dates = sorted(schedule_map.keys())
    curr_dt = datetime.strptime(all_dates[0], "%Y-%m-%d")
    last_dt = datetime.strptime(all_dates[-1], "%Y-%m-%d")
    while curr_dt <= last_dt:
        get_or_create_date(schedule_map, curr_dt.strftime("%Y-%m-%d"))
        curr_dt += timedelta(days=1)

def inject_static_schedules(schedule_map, facilities):
    """営業時間が決まっている店舗（ATM やコンビニなど）を、すべての日に加える。"""
    for date_str, day_data in schedule_map.items():
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        weekday = dt.weekday() # 0 が月曜日、5 が土曜日、6 が日曜日

        for m_shop in facilities:
            if "static-hours" not in m_shop:
                continue

            hours_str = ""
            if weekday < 5: # 月曜日から金曜日
                hours_str = m_shop["static-hours"].get("ordinary", "")
            elif weekday == 5: # 土曜日
                hours_str = m_shop["static-hours"].get("saturday", "")

            if hours_str and hours_str != "closed":
                start_time, end_time = "00:00", "00:00"
                if "-" in hours_str:
                    start_time, end_time = hours_str.split("-")

                day_data["facilities"].append({
                    "id": m_shop["id"],
                    "name": m_shop["name"],
                    "url": m_shop.get("url", ""),
                    "location": m_shop["location"],
                    "category": m_shop.get("category", "サービス"),
                    "headline": m_shop.get("headline", ""),
                    "google_map": "",
                    "image_url": "",
                    "start_time": start_time,
                    "end_time": end_time,
                    "business_hours": hours_str,
                    "note": ""
                })

def build_schedule_map(cafeteria_dir, kitchen_car_schedules, cafeteria_master_map,
                       kitchen_car_master_map, facilities, base_url, now_jst, extra_entries=()):
    """すべての取得元から、日付をキーにした営業情報を作る。

    加える順序に意味がある。食堂、キッチンカー、営業時間が決まっている店舗、臨時店舗の
    順に加え、各日の facilities もこの順に並ぶ。抜けている日を埋めてから、営業時間が
    決まっている店舗を加えるので、埋めた日にもその店舗が入る。臨時店舗は、ほかの
    取得元のエントリを置き換えられるように最後に加える。臨時店舗の日付は、抜けている
    日を埋める前に作っておく。

    営業情報と、マスターで引けなかった店舗を返す。
    """
    schedule_map = {}

    # 今日の前後（7日前から32日後まで）の日付は必ず作る。
    # ほかのデータがなくても、この期間には営業時間が決まっている店舗が表示される。
    start_init = now_jst - timedelta(days=7)
    for i in range(40):
        get_or_create_date(schedule_map, (start_init + timedelta(days=i)).strftime("%Y-%m-%d"))

    unresolved = add_cafeteria_schedules(schedule_map, cafeteria_dir, cafeteria_master_map, base_url)
    add_kitchen_car_schedules(schedule_map, kitchen_car_schedules, kitchen_car_master_map)
    for date_str, _ in extra_entries:
        get_or_create_date(schedule_map, date_str)
    fill_date_gaps(schedule_map)
    inject_static_schedules(schedule_map, facilities)
    add_extra_schedules(schedule_map, extra_entries)
    return schedule_map, unresolved

def write_daily_api(schedule_map, api_schedule_dir, now_jst):
    """api/schedule/{date} と、today、yesterday、tomorrow のファイルを書き出す。"""
    for date_str, data in schedule_map.items():
        save_json(data, os.path.join(api_schedule_dir, f"{date_str}"))

    shortcuts = {
        "today": now_jst.strftime("%Y-%m-%d"),
        "yesterday": (now_jst - timedelta(days=1)).strftime("%Y-%m-%d"),
        "tomorrow": (now_jst + timedelta(days=1)).strftime("%Y-%m-%d")
    }
    for label, d_str in shortcuts.items():
        if d_str in schedule_map:
            save_json(schedule_map[d_str], os.path.join(api_schedule_dir, f"{label}"))

def write_weekly_api(schedule_map, api_schedule_dir, now_jst):
    """api/schedule/weeks/{n} を、今週からデータのある最後の週まで書き出す。"""
    current_monday = now_jst - timedelta(days=now_jst.weekday())
    all_dates = sorted(schedule_map.keys())
    max_date_str = all_dates[-1] if all_dates else now_jst.strftime("%Y-%m-%d")
    max_dt = datetime.strptime(max_date_str, "%Y-%m-%d").replace(tzinfo=JST)

    delta_days = (max_dt - current_monday).days
    total_weeks = (delta_days // 7) + 1 if delta_days >= 0 else 1

    for w in range(total_weeks):
        week_start = current_monday + timedelta(weeks=w)
        daily_schedules = [schedule_map.get((week_start + timedelta(days=i)).strftime("%Y-%m-%d"), {"date": (week_start + timedelta(days=i)).strftime("%Y-%m-%d"), "facilities": [], "sources": []}) for i in range(7)]
        week_data = {
            "week_index": w,
            "start_date": week_start.strftime("%Y-%m-%d"),
            "end_date": (week_start + timedelta(days=6)).strftime("%Y-%m-%d"),
            "timezone": "JST",
            "daily_schedules": daily_schedules
        }
        # weeks/0、weeks/1 などに書き出す。今週の分は week にも書き出す。
        os.makedirs(os.path.join(api_schedule_dir, "weeks"), exist_ok=True)
        save_json(week_data, os.path.join(api_schedule_dir, f"weeks/{w}"))
        if w == 0: save_json(week_data, os.path.join(api_schedule_dir, "week"))

def write_shops_api(schedule_map, output_dir):
    """api/shops/{id} と一覧を書き出す。店舗を、ID をキーにした辞書で返す。"""
    all_shops = {}
    for date_str, data in sorted(schedule_map.items()):
        for c in data["facilities"]:
            sid = c["id"]
            if sid not in all_shops:
                all_shops[sid] = {**{k: v for k, v in c.items() if k not in ["start_time", "end_time", "business_hours", "note", "date"]}, "schedules": []}
            all_shops[sid]["schedules"].append({"date": date_str, "location": c["location"], "start_time": c["start_time"], "end_time": c["end_time"], "note": c["note"]})

    api_shops_dir = os.path.join(output_dir, "api/shops")
    shops_index = {"shops": []}
    for sid, sdata in all_shops.items():
        save_json(sdata, os.path.join(api_shops_dir, f"{sid}"))
        shops_index["shops"].append({k: v for k, v in sdata.items() if k != "schedules"})
    save_json(shops_index, os.path.join(api_shops_dir, "index.json"))
    return all_shops

def build_status_source(filename, info, base_url):
    """PDF のメタデータから、api/status の sources の1件を作る。

    month は、その PDF が対象とする月である。フロントエンドは month を見て、
    「まだ公開されていない」と「終日休業」を見分ける（休業日にも取得元はない）。
    last_modified は HTTP の日付の形式で、古い PDF の fetched_at は UTC なので、
    ほかの日時と同じように、どちらも日本時間に変換する。
    """
    m = re.fullmatch(r"(\d{4})_(\d{2})\.pdf", filename)
    info = info if isinstance(info, dict) else {}
    last_modified = None
    if info.get("last-modified"):
        try:
            last_modified = parsedate_to_datetime(info["last-modified"]).astimezone(JST).isoformat()
        except (TypeError, ValueError):
            pass
    fetched_at = info.get("fetched_at")
    if fetched_at:
        try:
            fetched_at = datetime.fromisoformat(fetched_at).astimezone(JST).isoformat()
        except (TypeError, ValueError):
            pass
    return {
        "name": filename,
        "url": f"{base_url}/daily/{filename}",
        "month": f"{m.group(1)}-{m.group(2)}" if m else None,
        "last_modified": last_modified,
        "fetched_at": fetched_at,
    }

def write_status_api(schedule_map, shop_count, metadata, base_url, output_dir, last_updated):
    """api/status を書き出す。生成した日時を含めるのは、このファイルだけである。"""
    dates = sorted(schedule_map.keys())
    global_sources = []
    if isinstance(metadata, dict):
        for filename, info in metadata.items():
            global_sources.append(build_status_source(filename, info, base_url))

    save_json({
        "last_updated": last_updated,
        "timezone": "JST",
        "data_range": {"start": dates[0] if dates else "", "end": dates[-1] if dates else ""},
        "shop_count": shop_count,
        "sources": global_sources
    }, os.path.join(output_dir, "api/status"))

def generator(cafeteria_dir, kitchen_cars_path, master_path, output_dir, kitchen_cars_archive, base_url, extra_dir=None):
    now_jst = datetime.now(JST)
    today_str = now_jst.strftime("%Y-%m-%d")
    last_updated = now_jst.isoformat()
    base_url = base_url.rstrip("/")

    cafeteria_master_map, kitchen_car_master_map, facilities = load_master(master_path)

    # 取得した PDF のメタデータ（更新日時など）を、出力先の daily/ から読む
    metadata = load_json(os.path.join(output_dir, "daily/.metadata.json"))

    scraped = load_json(kitchen_cars_path)
    if isinstance(scraped, dict):
        scraped = []
    past_archive = load_json(kitchen_cars_archive)
    if isinstance(past_archive, dict):
        past_archive = []

    # 実際に何があったかの記録はアーカイブにしか残らないので、ここで書き戻す。
    # 毎朝のワークフローが、これを main にコミットする。
    kitchen_car_schedules = merge_kitchen_car_archive(past_archive, scraped, today_str)
    save_json(kitchen_car_schedules, kitchen_cars_archive)

    extra_entries, extra_problems = load_extra_schedules(extra_dir)

    schedule_map, unresolved = build_schedule_map(cafeteria_dir, kitchen_car_schedules, cafeteria_master_map,
                                                  kitchen_car_master_map, facilities, base_url, now_jst,
                                                  extra_entries)
    report_unresolved_shops(unresolved)
    report_extra_problems(extra_problems)

    api_schedule_dir = os.path.join(output_dir, "api/schedule")
    write_daily_api(schedule_map, api_schedule_dir, now_jst)
    write_weekly_api(schedule_map, api_schedule_dir, now_jst)
    all_shops = write_shops_api(schedule_map, output_dir)
    write_status_api(schedule_map, len(all_shops), metadata, base_url, output_dir, last_updated)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cafeteria-dir", required=True)
    parser.add_argument("--kitchen-cars", required=True)
    parser.add_argument("--kitchen-cars-archive", required=True)
    parser.add_argument("--master", required=True)
    parser.add_argument("-o", "--output-dir", required=True)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--extra-dir", default=None, help="臨時店舗などのJSONを置くディレクトリ")
    args = parser.parse_args()
    generator(args.cafeteria_dir, args.kitchen_cars, args.master, args.output_dir, args.kitchen_cars_archive,
              args.base_url, args.extra_dir)
