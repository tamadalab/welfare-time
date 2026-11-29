---
title: "💻 API 利用ガイド"
type: "help"
---

Welfare TIME のデータを活用するためのAPIエンドポイントです。すべてGETリクエストでアクセス可能です。

## 1. 今日の予定 (`/api/schedule/today`)

当日の食堂およびキッチンカーの営業情報リストを返します。

```json
{
  "date": "2026-05-18",
  "timezone": "JST",
  "facilities": [
    {
      "id": "shop-id",
      "name": "食堂名",
      "location": "場所",
      "category": "食堂",
      "url": "...",
      "start_time": "11:00",
      "end_time": "14:00",
      "business_hours": "11:00～14:00",
      "note": "備考"
    }
  ]
}
```

常設ではない店舗や、大学の管理外の店舗には、`"temporary": true` が付きます。大学が営業情報を公開している店舗には、この項目はありません。

### その他

- `/api/schedule/YYYY-MM-DD` の GET リクエストにより当該日時の営業店舗の情報を取得できます。
- `/api/schedule/tomorrow`, `/api/schedule/yesterday` で翌日、昨日の営業店舗の情報を取得できます。
- データ全体の更新時刻は `/api/status` の `last_updated` で取得できます。

## 2. 週単位の予定 (`/api/schedule/week`)

今週（月曜日から日曜日まで）の7日分の営業情報を返します。

```json
{
  "week_index": 0,
  "start_date": "2026-05-18",
  "end_date": "2026-05-24",
  "timezone": "JST",
  "daily_schedules": [
    {
      "date": "2026-05-18",
      "timezone": "JST",
      "facilities": [
        {
          "id": "shop-id",
          "name": "食堂名",
          "location": "場所",
          "category": "食堂",
          "url": "...",
          "start_time": "11:00",
          "end_time": "14:00",
          "business_hours": "11:00～14:00",
          "note": "備考"
        }
      ],
      "sources": []
    }
  ]
}
```

- `week_index`：今週を 0 とした週の番号です。
- `start_date`、`end_date`：その週の月曜日と日曜日の日付です。
- `daily_schedules`：月曜日から日曜日までの7日分の配列です。各要素は、日付ごとの API（`/api/schedule/YYYY-MM-DD`）と同じ形です。データのない日は、`facilities` と `sources` が空の配列になります。

### その他

- `/api/schedule/weeks/{n}` で、`n` 週後の営業情報を取得できます。`n` は 0 が今週、1 が来週です。`/api/schedule/week` は `/api/schedule/weeks/0` と同じ内容です。
- 取得できるのは、データのある最後の日を含む週までです。

## 3. 店舗一覧 (`/api/shops`)

登録されている全店舗のマスター情報および営業スケジュール履歴です。

```json
{
  "shops": [
    {
      "id": "shop-id",
      "name": "店舗名",
      "location": "場所",
      "category": "食堂",
      "url": "..."
    }
  ]
}
```

### 当該店舗の営業日時

`/api/shops/{shop-id}` で、その店舗の営業日時の一覧を取得できます。

```json
{
  "id": "shop-id",
  "name": "店舗名",
  "location": "場所",
  "category": "食堂",
  "url": "...",
  "schedules": [
    {
      "date": "2026-05-18",
      "location": "場所",
      "start_time": "11:00",
      "end_time": "14:00",
      "note": "備考"
    }
  ]
}
```

`schedules` は、その店舗が営業する（した）日の一覧で、日付の古い順に並びます。キッチンカーは日によって場所が変わるので、`location` は日ごとの値を返します。

## 4. ステータス情報 (`/api/status`)

データセット全体の更新状況と範囲を確認します。

```json
{
  "last_updated": "2026-05-18T07:00:00+09:00",
  "timezone": "JST",
  "data_range": { "start": "2026-05-01", "end": "2026-06-30" },
  "shop_count": 42,
  "sources": [
    {
      "name": "2026_05.pdf",
      "url": "https://tamadalab.github.io/welfare-time/daily/2026_05.pdf",
      "month": "2026-05",
      "last_modified": "2026-05-01T10:15:00+09:00",
      "fetched_at": "2026-05-02T07:03:12+09:00"
    }
  ]
}
```

`sources` は、取得済みの食堂の営業カレンダー（PDF）の一覧です。

- `month`：その PDF が対象とする月（`YYYY-MM`）。ファイル名から分からないときは `null` です。
- `last_modified`：大学サイトで PDF が更新された日時。分からないときは `null` です。
- `fetched_at`：このサイトが PDF を取得した日時。

ある月の食堂の営業予定が公開済みかどうかは、`month` で判定してください。日付ごとの API の `sources` は、その日に営業の予定がある PDF だけを返すので、日曜日や一斉休業の日にも空になります。
