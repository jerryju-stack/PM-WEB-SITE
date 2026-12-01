"""Inspect the original OOXML independently of the site's import and export code."""
import argparse
import hashlib
import json
import posixpath
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import ZipFile


def inventory(path):
    with ZipFile(path) as book:
        read = lambda name: ET.fromstring(book.read(name))
        workbook = read("xl/workbook.xml")
        rels = {r.get("Id"): r.get("Target") for r in read("xl/_rels/workbook.xml.rels")}
        strings = []
        if "xl/sharedStrings.xml" in book.namelist():
            strings = ["".join(t.text or "" for t in s.iterfind(".//{*}t")) for s in read("xl/sharedStrings.xml")]
        sheets = {}
        for sheet in workbook.findall(".//{*}sheet"):
            rid = next(v for k, v in sheet.attrib.items() if k.endswith("}id"))
            part = posixpath.join("xl", rels[rid]).lstrip("/")
            root = read(part)
            rows, formulas = {}, {}
            for cell in root.findall(".//{*}sheetData/{*}row/{*}c"):
                ref = cell.get("r")
                col, row = re.fullmatch(r"([A-Z]+)(\d+)", ref).groups()
                value = cell.findtext("{*}v")
                if cell.get("t") == "s" and value is not None:
                    value = strings[int(value)]
                elif cell.get("t") == "inlineStr":
                    value = "".join(t.text or "" for t in cell.iterfind(".//{*}t"))
                elif value and cell.get("t") in (None, "n"):
                    value = float(value)
                    if value.is_integer():
                        value = int(value)
                if value is not None and value != "":
                    rows.setdefault(row, {})[col] = value
                formula = cell.find("{*}f")
                if formula is not None:
                    formulas[ref] = formula.text or formula.attrib
            sheets[sheet.get("name")] = dict(part=part, state=sheet.get("state", "visible"), rows=rows,
                formulaCount=len(formulas), formulas=formulas,
                structure={key:[el.attrib for el in root.iterfind(".//{*}"+key)] for key in
                    ["dimension","sheetProtection","dataValidation","conditionalFormatting","pageSetup","tablePart"]})
        return dict(sha256=hashlib.sha256(path.read_bytes()).hexdigest(), sheets=sheets,
            tables=[read(n).attrib for n in book.namelist() if re.fullmatch("xl/tables/[^/]+.xml", n)],
            definedNames={n.get("name"): n.text for n in workbook.findall(".//{*}definedName")})


def verify_export(original, exported):
    def business(data):
        view = data["sheets"]["Timing浏览"]["rows"]
        result = {}
        for key, values in view.items():
            if int(key) >= 10 and values.get("A"):
                row = [values.get(c, "") for c in "BCDEFGHIJKL"]
                row[9] = str(row[9]).replace(" ", "")
                result[values["A"]] = row
        return result

    def detail(data):
        rows = data["sheets"]["5252执行明细"]["rows"]
        return [row for n, row in rows.items() if int(n) >= 8 and row.get("A")]

    controls = [("3", "B"), ("3", "D"), ("3", "F"), ("4", "B"), ("5", "B"), ("5", "D")]
    for row, col in controls:
        original_view = original["sheets"]["Timing浏览"]["rows"]
        exported_view = exported["sheets"]["Timing浏览"]["rows"]
        if original_view[row].get(col) != exported_view[row].get(col):
            raise ValueError(f"Workbook view control differs at {col}{row}")
    before, after = business(original), business(exported)
    different = [wbs for wbs in before.keys() | after.keys() if before.get(wbs) != after.get(wbs)]
    if different or detail(original) != detail(exported):
        raise ValueError(f"Business comparison failed at WBS {different} or source detail rows")
    print(f"{len(before)} task rows, {len(detail(original))} source rows, zero differences")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--json", type=Path, help="Write full cell baseline to an isolated acceptance directory")
    parser.add_argument("--compare", type=Path, help="Compare exported view caches and source rows by business fields")
    args = parser.parse_args()
    data = inventory(args.workbook)
    if args.json:
        args.json.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    if args.compare:
        verify_export(data, inventory(args.compare))
    print(data["sha256"], data["tables"], data["definedNames"])
    for name, sheet in data["sheets"].items():
        print(name, sheet["part"], sheet["state"], sheet["formulaCount"], sheet["structure"])
        for row, values in list(sheet["rows"].items())[:11]:
            print(row, dict(list(values.items())[:40]))
