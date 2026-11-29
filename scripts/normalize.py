"""仕様書 resources/spec/data.md で定める文字列の正規化の関数。"""

import unicodedata
import re

def squash_name(x):
    """名前と備考を正規化する。NFKC にし、括弧を全角にし、連続する空白を1つにまとめる。"""
    if not isinstance(x, str): return ""
    x = unicodedata.normalize("NFKC", x)
    x = x.replace("(", "（").replace(")", "）")
    x = re.sub(r"\s+", " ", x).strip()
    return x

def squash_field(x):
    """場所や時刻を正規化する。NFKC にし、空白をすべて除き、括弧と ~ を全角にする。"""
    if not isinstance(x, str): return ""
    x = unicodedata.normalize("NFKC", x)
    x = re.sub(r"\s+", "", x)
    x = x.replace("(", "（").replace(")", "）")
    x = x.replace("~", "～")
    return x

def slugify(text):
    """文字列を、ID に使える小文字とハイフンの形にする。"""
    return re.sub(r"[^\w\s-]", "", text).strip().lower().replace(" ", "-")

def get_id_from_url(url, fallback_name):
    """URL の最後の部分を ID にする。URL がないときは、名前から作る。"""
    if url:
        match = re.search(r"/([^/]+)$", url.strip("/"))
        if match:
            return match.group(1)
    return slugify(fallback_name)
