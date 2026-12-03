"""Parse the legacy UI JavaScript files to catch syntax errors.

esprima is a pure-python JS parser, so this works without a JS runtime.
Run:  python supplemental/scripts/check_legacy_js.py
"""

from __future__ import annotations

import sys
from pathlib import Path

import esprima

LEGACY_DIR = Path(__file__).resolve().parents[2] / "internal" / "site" / "legacy"

# Syntax that must not appear: everything below ES5. iOS 12.5.8 Safari handles
# most ES6, but the whole point of this UI is to stay comfortably below it.
FORBIDDEN = {
    "ArrowFunctionExpression": "arrow function",
    "TemplateLiteral": "template literal",
    "ClassDeclaration": "class declaration",
    "ClassExpression": "class expression",
    "LetDeclaration": "let declaration",
    "ComprehensionBlock": "comprehension",
    "SpreadElement": "spread element",
    "RestElement": "rest parameter",
    "ForOfStatement": "for..of",
    "YieldExpression": "yield",
    "Property": "computed/short-hand property",
}


def walk(node):
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from walk(item)


def main() -> int:
    failures = 0
    for path in sorted(LEGACY_DIR.glob("*.js")):
        source = path.read_text(encoding="utf-8")
        try:
            tree = esprima.toDict(esprima.parseScript(source, loc=True, tolerant=False))
        except Exception as exc:  # noqa: BLE001 - report any parse failure
            failures += 1
            print(f"FAIL  {path.name}: {exc}")
            continue

        problems = []
        for node in walk(tree):
            kind = node.get("type")
            if kind in ("VariableDeclaration",) and node.get("kind") not in ("var", None):
                problems.append(f"{node.get('kind')} declaration at line {node.get('loc', {}).get('start', {}).get('line')}")
            if kind in FORBIDDEN:
                label = FORBIDDEN[kind]
                if kind == "Property" and (node.get("computed") or node.get("method") or node.get("shorthand")):
                    problems.append(f"{label} at line {node.get('loc', {}).get('start', {}).get('line')}")
                elif kind != "Property":
                    problems.append(f"{label} at line {node.get('loc', {}).get('start', {}).get('line')}")

        if problems:
            failures += 1
            print(f"FAIL  {path.name}: not ES5")
            for problem in problems[:10]:
                print(f"      {problem}")
        else:
            print(f"OK    {path.name}")

    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
