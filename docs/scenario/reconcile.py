"""Computes the intake totals with SQL, separately from check.test.mjs, and compares both with expected.json.
Run from the repository root: python3 docs/scenario/reconcile.py"""
import csv, json, re, sqlite3, statistics
from pathlib import Path

here = Path(__file__).parent / "fixtures"
rows = lambda name: list(csv.reader((here / name).open()))[1:]
expected = json.loads((here / "expected.json").read_text())
db = sqlite3.connect(":memory:")
db.create_function("valid", 1, lambda s: int(bool(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", s))))
db.execute("CREATE TABLE raw (n INTEGER PRIMARY KEY, ref, org, opened, assigned, moves INT, minutes INT, class, summary)")
db.executemany("INSERT INTO raw (ref,org,opened,assigned,moves,minutes,class,summary) VALUES (?,?,?,?,?,?,?,?)", rows("intake-export.csv"))
db.execute("CREATE TABLE label (ref, disposition, queue, split)")
db.executemany("INSERT INTO label VALUES (?,?,?,?)", rows("case-labels.csv"))
db.execute("CREATE VIEW ok AS SELECT * FROM raw WHERE ref<>'' AND org='northline' AND valid(opened) AND valid(assigned) AND assigned>=opened")
db.execute("CREATE VIEW kept AS SELECT * FROM ok WHERE n IN (SELECT min(n) FROM ok GROUP BY ref)")
one = lambda sql: db.execute(sql).fetchone()
waits = [r[0] for r in db.execute("SELECT round((julianday(assigned)-julianday(opened))*1440) FROM kept")]
base, intake = expected["baseline"], expected["intake"]
checks = {
    "raw, accepted": (one("SELECT (SELECT count(*) FROM raw), (SELECT count(*) FROM kept)"), (intake["rawRows"], intake["accepted"])),
    "reassigned, moves, minutes": (one("SELECT sum(moves>0), sum(moves), sum(minutes) FROM kept"), (base["casesReassigned"], base["totalReassignments"], base["totalTriageMinutes"])),
    "assignable cases": (one("SELECT count(*), sum(moves>0), sum(minutes) FROM kept JOIN label USING (ref) WHERE disposition='assign'"), tuple(base["assignable"].values())),
    "median wait": (statistics.median(waits), base["medianMinutesToFirstAssignment"]),
}
for name, (actual, want) in checks.items():
    assert actual == want, f"{name}: {actual} != {want}"
    print(f"ok  {name}: {actual}")
