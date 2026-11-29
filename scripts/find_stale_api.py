"""gh-pages で配信しているが、今は生成されなくなった API のファイルを一覧する。

毎朝のデプロイは public/api を削除して作り直すので、生成されなくなったファイルは、
次のデプロイで配信されなくなる。店舗の ID を変えたときなどに、どのファイルが
消えるかを事前に確かめるために使う。

あるべきファイルを決めるのは生成結果だけなので、先に `just generate` を実行し、
その出力と、デプロイ済みのブランチを比べる。

    just generate
    python3 scripts/find_stale_api.py

どのファイルが古いかは、*今の* データで決まる。アーカイブ
（data/kitchen_cars_past.json）を戻すと、店舗が生成結果に戻るので、
結果を信じる前に、必ず生成し直す。
"""

import argparse
import os
import subprocess
import sys


def deployed_files(branch, prefix):
    """指定した git のブランチで、prefix の下にあるファイルを一覧する。"""
    out = subprocess.run(
        ["git", "ls-tree", "-r", "--name-only", "-z", branch, prefix],
        capture_output=True, check=True,
    ).stdout.decode("utf-8")
    return {p for p in out.split("\0") if p}


def generated_files(output_dir, prefix):
    """output_dir/prefix の下にあるファイルを、output_dir からの相対パスで一覧する。"""
    results = set()
    for root, _, files in os.walk(os.path.join(output_dir, prefix)):
        for name in files:
            path = os.path.join(root, name)
            results.add(os.path.relpath(path, output_dir))
    return results


def find_stale(output_dir, branch, prefix):
    deployed = deployed_files(branch, prefix)
    generated = generated_files(output_dir, prefix)
    if not generated:
        print(f"No generated files under {output_dir}/{prefix}. Run 'just generate' first.",
              file=sys.stderr)
        sys.exit(2)
    return sorted(deployed - generated), sorted(generated - deployed), deployed, generated


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Find stale API files on the deployed branch")
    parser.add_argument("-o", "--output-dir", default="static",
                        help="Directory the generator wrote to (default: static)")
    parser.add_argument("-b", "--branch", default="origin/gh-pages",
                        help="Deployed branch to audit (default: origin/gh-pages)")
    parser.add_argument("-p", "--prefix", default="api/",
                        help="Path prefix to compare (default: api/)")
    args = parser.parse_args()

    stale, undeployed, deployed, generated = find_stale(args.output_dir, args.branch, args.prefix)

    print(f"deployed: {len(deployed)}, generated: {len(generated)}")
    print(f"\nStale ({len(stale)}) - on {args.branch} but no longer generated:")
    for path in stale:
        print(f"  {path}")
    print(f"\nNot yet deployed ({len(undeployed)}) - generated but missing from {args.branch}:")
    for path in undeployed:
        print(f"  {path}")

    sys.exit(1 if stale else 0)
