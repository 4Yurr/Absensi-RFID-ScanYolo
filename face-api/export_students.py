"""Generate a Supabase SQL Editor import from a trusted face database."""

import argparse
import pickle
from pathlib import Path


def build_sql(database):
    students = {}
    for record in database.values():
        npm = str(record["npm"]).strip()
        name = record["nama"].strip()
        if not npm.isascii() or not npm.isdecimal() or not name or npm in students:
            raise ValueError(f"NPM atau nama tidak valid, atau NPM duplikat: {npm!r}")
        students[npm] = name
    if not students:
        raise ValueError("Dataset kosong.")

    values = ",\n".join(
        "('%s', '%s')" % (npm, name.replace("'", "''"))
        for npm, name in sorted(students.items())
    )
    return f"""BEGIN;
SET LOCAL standard_conforming_strings = on;
CREATE TEMP TABLE face_roster (npm text PRIMARY KEY, nama text NOT NULL) ON COMMIT DROP;
INSERT INTO face_roster VALUES
{values};

LOCK TABLE public.students IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.students (nim, nama, uid, universitas, divisi)
SELECT r.npm, r.nama, 'NPM' || r.npm, '', ''
FROM face_roster r
WHERE NOT EXISTS (
    SELECT 1 FROM public.students s WHERE btrim(s.nim::text) = r.npm
);

DO $$
BEGIN
    IF EXISTS (
        SELECT r.npm FROM face_roster r
        LEFT JOIN public.students s ON btrim(s.nim::text) = r.npm
        GROUP BY r.npm
        HAVING count(s.id) <> 1 OR count(nullif(btrim(s.uid), '')) <> 1
    ) THEN
        RAISE EXCEPTION 'Periksa NPM duplikat atau UID kosong pada tabel students.';
    END IF;
END $$;
SELECT count(*) AS npm_terdaftar FROM face_roster;
COMMIT;
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with args.dataset.open("rb") as source:
        sql = build_sql(pickle.load(source))
    args.output.write_text(sql, encoding="utf-8")
