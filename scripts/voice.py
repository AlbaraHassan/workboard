"""Local store of my own Slack messages for the Workboard Voice tab: ingest, embed, query, rules, lint."""

import argparse
import hashlib
import json
import math
import os
import re
import sqlite3
import sys
import tempfile
import time
import unittest

MODEL_REPO = "Xenova/multilingual-e5-small"
MODEL_FILES = ("onnx/model_quantized.onnx", "tokenizer.json")
MODEL_NAME = "multilingual-e5-small-int8"
MAX_TOKENS = 256
BATCH = 32
SHOWN = 600
THIN = 5
LENGTH_FLOOR = 20
LENGTH_LEAST = 8

SCHEMA = """
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, ts REAL, channel_id TEXT, channel_name TEXT, kind TEXT, person TEXT,
  is_thread INTEGER, thread_ts TEXT, lang TEXT, text TEXT, context_text TEXT, context_author TEXT,
  source TEXT, emb BLOB, model TEXT);
CREATE INDEX IF NOT EXISTS messages_pkl ON messages(person, kind, lang);
CREATE INDEX IF NOT EXISTS messages_ts ON messages(ts);
CREATE TABLE IF NOT EXISTS corrections(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, person TEXT, kind TEXT,
  draft_text TEXT, sent_text TEXT, loop_id TEXT);
CREATE TABLE IF NOT EXISTS denials(ts REAL, person TEXT, kind TEXT, rule TEXT, text TEXT);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
"""

KINDS = ("dm", "mpim", "channel")
DIACRITICS = re.compile(r"[čćšžđČĆŠŽĐ]")
WORD = re.compile(r"[a-zA-ZčćšžđČĆŠŽĐ']+")
BS_WORDS = set(
    "je da sam se na za sta kako moze mozes nije ali evo aj brate jes ima nema kad sad ovo ono tu ma hvala "
    "fala li ces cu bi nebi jel jesi jesil sto gdje pa al vec malo mozel treba reko iskr nmg ja ti mi vi ga mu "
    "od iz sa po samo bas jos kasnim pogledat oke hocu hoces bolje dobro nisam jesam kod nesto nista sve svi "
    "zasto ako onda bio bila bilo radi radim imam imas znam znas mislim vidi vidim nemoj ajde idem".split()
)
EN_WORDS = set(
    "the is are and you it for in of that this can will what have was with my if not just be we review "
    "thanks think yep cool sure lgtm hey would could should there they them their about from your has had "
    "been did does get got let know need want please still also when then than which".split()
)
GREETINGS = {
    "hey", "hi", "hello", "hiya", "yo", "morning", "cao", "ćao", "zdravo", "pozz", "pozdrav", "ej", "ee",
    "eej", "selam", "merhaba", "dear", "greetings", "hej", "heyy",
}
AI_PHRASES = (
    "i hope this message finds you",
    "i hope this finds you",
    "hope this email finds you",
    "feel free to",
    "don't hesitate",
    "dont hesitate",
    "please let me know if you have any questions",
    "let me know if you need anything else",
    "i wanted to reach out",
    "just wanted to follow up",
    "circle back",
    "touch base",
    "happy to help",
    "great question",
    "i'd be happy to",
    "id be happy to",
    "as an ai",
    "delve",
    "in summary",
    "best regards",
    "kind regards",
    "certainly!",
    "absolutely!",
)


def style_dir(given=""):
    return given or os.environ.get("WORKBOARD_STYLE_DIR") or os.path.expanduser("~/.claude/workboard/style")


def private_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)
    return path


def connect(folder):
    private_dir(folder)
    path = os.path.join(folder, "style.db")
    db = sqlite3.connect(path)
    os.chmod(path, 0o600)
    db.row_factory = sqlite3.Row
    db.executescript(SCHEMA)
    return db


def clean(text):
    text = re.sub(r"```[\s\S]*?```", " ", text or "")
    text = re.sub(r"`[^`]*`", " ", text)
    text = re.sub(r"<@[A-Z0-9]+(\|[^>]*)?>", " ", text)
    text = re.sub(r"<#[A-Z0-9]+(\|[^>]*)?>", " ", text)
    text = re.sub(r"<(https?|mailto):[^>]*>", " ", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r":[a-z0-9_+-]+:", " ", text)
    return text


def lang_of(text):
    body = clean(text)
    if DIACRITICS.search(body):
        return "bs"
    words = [one.lower() for one in WORD.findall(body)]
    bs = sum(1 for one in words if one in BS_WORDS)
    en = sum(1 for one in words if one in EN_WORDS)
    if bs > en:
        return "bs"
    if en > bs:
        return "en"
    return ""


def words_of(text):
    return [one for one in clean(text).split() if re.search(r"\w", one)]


def opener_of(text):
    words = words_of(text)
    if not words:
        return ""
    return re.sub(r"[^\w']", "", words[0].lower())


def percentile(values, share):
    if not values:
        return 0
    ordered = sorted(values)
    at = min(len(ordered) - 1, max(0, int(math.ceil(share * len(ordered))) - 1))
    return ordered[at]


def model_dir(folder, given=""):
    return given or os.path.join(folder, "model")


def has_model(path):
    return all(os.path.isfile(os.path.join(path, name)) for name in MODEL_FILES)


class Embedder:
    def __init__(self, path):
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.np = np
        self.tokenizer = Tokenizer.from_file(os.path.join(path, "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=MAX_TOKENS)
        pad = self.tokenizer.token_to_id("<pad>")
        self.tokenizer.enable_padding(pad_id=1 if pad is None else pad, pad_token="<pad>")
        options = ort.SessionOptions()
        options.log_severity_level = 3
        self.session = ort.InferenceSession(
            os.path.join(path, MODEL_FILES[0]), options, providers=["CPUExecutionProvider"]
        )
        self.inputs = [one.name for one in self.session.get_inputs()]
        self.name = MODEL_NAME

    def embed(self, texts, prefix):
        np = self.np
        parts = []
        for start in range(0, len(texts), BATCH):
            batch = self.tokenizer.encode_batch([prefix + one for one in texts[start : start + BATCH]])
            ids = np.array([one.ids for one in batch], dtype=np.int64)
            mask = np.array([one.attention_mask for one in batch], dtype=np.int64)
            feed = {}
            for name in self.inputs:
                if name == "input_ids":
                    feed[name] = ids
                elif name == "attention_mask":
                    feed[name] = mask
                elif name == "token_type_ids":
                    feed[name] = np.zeros_like(ids)
            hidden = self.session.run(None, feed)[0]
            weight = mask[..., None].astype(np.float32)
            pooled = (hidden * weight).sum(axis=1) / np.clip(weight.sum(axis=1), 1e-9, None)
            pooled = pooled / np.clip(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-12, None)
            parts.append(pooled.astype(np.float32))
        return np.vstack(parts) if parts else np.zeros((0, 384), dtype=np.float32)


class FakeEmbedder:
    name = "fake"

    def embed(self, texts, prefix):
        import numpy as np

        rows = []
        for text in texts:
            vector = np.zeros(64, dtype=np.float32)
            for word in WORD.findall(text.lower()):
                if word in ("query", "passage"):
                    continue
                vector[int(hashlib.md5(word.encode()).hexdigest(), 16) % 64] += 1.0
            norm = float(np.linalg.norm(vector)) or 1.0
            rows.append(vector / norm)
        return np.vstack(rows) if rows else np.zeros((0, 64), dtype=np.float32)


EMBEDDER = {"make": None}


def embedder_for(args):
    if EMBEDDER["make"]:
        return EMBEDDER["make"]()
    path = model_dir(style_dir(args.dir), args.model_dir)
    if not has_model(path):
        return None
    return Embedder(path)


def embed_pending(db, embedder, limit=0):
    sql = "SELECT id, text FROM messages WHERE emb IS NULL OR model IS NOT ? ORDER BY ts DESC"
    rows = db.execute(sql + (f" LIMIT {int(limit)}" if limit else ""), (embedder.name,)).fetchall()
    if not rows:
        return 0
    vectors = embedder.embed([clean(one["text"]).strip() or one["text"] for one in rows], "passage: ")
    db.executemany(
        "UPDATE messages SET emb = ?, model = ? WHERE id = ?",
        [(vectors[at].tobytes(), embedder.name, one["id"]) for at, one in enumerate(rows)],
    )
    db.commit()
    return len(rows)


def pending_count(db, name):
    return db.execute("SELECT COUNT(*) FROM messages WHERE emb IS NULL OR model IS NOT ?", (name,)).fetchone()[0]


def set_meta(db, pairs):
    for key, value in pairs:
        db.execute("INSERT OR REPLACE INTO meta(key, value) VALUES(?, ?)", (key, str(value)))
    db.commit()


def meta_of(db):
    return {one["key"]: one["value"] for one in db.execute("SELECT key, value FROM meta")}


def row_of(raw, source):
    if not isinstance(raw, dict):
        return None
    ts = str(raw.get("ts") or "").strip()
    channel = str(raw.get("channel_id") or "").strip()
    kind = str(raw.get("kind") or "")
    person = str(raw.get("person") or "").strip()
    text = str(raw.get("text") or "").strip()
    if not re.match(r"^\d+(\.\d+)?$", ts) or not channel or kind not in KINDS or not person or not text:
        return None
    thread = str(raw.get("thread_ts") or "")
    return (
        f"{channel}:{ts}",
        float(ts),
        channel,
        str(raw.get("channel_name") or ""),
        kind,
        person,
        1 if thread and thread != ts else 0,
        thread,
        lang_of(text),
        text,
        str(raw.get("context_text") or "")[:SHOWN],
        str(raw.get("context_author") or ""),
        source,
    )


def ingest(db, lines, source):
    added = 0
    skipped = 0
    newest = 0.0
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            row = row_of(json.loads(line), source)
        except ValueError:
            row = None
        if not row:
            skipped += 1
            continue
        cursor = db.execute(
            "INSERT OR IGNORE INTO messages(id, ts, channel_id, channel_name, kind, person, is_thread, thread_ts,"
            " lang, text, context_text, context_author, source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            row,
        )
        added += cursor.rowcount
        newest = max(newest, row[1])
    meta = meta_of(db)
    pairs = [("last_ingest", time.time())]
    if newest > float(meta.get("newest_ts") or 0):
        pairs.append(("newest_ts", newest))
    set_meta(db, pairs)
    return {"added": added, "skipped": skipped}


def people(db):
    rows = db.execute(
        "SELECT person, kind, COUNT(*) AS n FROM messages GROUP BY person, kind ORDER BY person"
    ).fetchall()
    found = {}
    for one in rows:
        item = found.setdefault(one["person"], {"person": one["person"], "count": 0, "kind": one["kind"], "most": 0})
        item["count"] += one["n"]
        if one["n"] > item["most"]:
            item["kind"] = one["kind"]
            item["most"] = one["n"]
    listed = sorted(found.values(), key=lambda one: -one["count"])
    for one in listed:
        one.pop("most", None)
    return listed


def resolve(db, who):
    who = (who or "").strip()
    if not who:
        return ""
    known = people(db)
    lowered = who.lower()
    for one in known:
        if one["person"].lower() == lowered:
            return one["person"]
    if lowered.startswith("#"):
        return ""
    names = [part for part in re.split(r"[,&+/]|\band\b", lowered) if part.strip()]
    firsts = [part.strip().split()[0] for part in names]
    hits = []
    for one in known:
        tokens = [token for token in re.split(r"[\s,]+", one["person"].lower()) if token]
        if all(any(token.startswith(first) for token in tokens) for first in firsts):
            if one["person"].startswith("#"):
                continue
            hits.append(one)
    if not hits:
        return ""
    if len(firsts) == 1:
        singles = [one for one in hits if "," not in one["person"]]
        hits = singles or hits
    return hits[0]["person"]


def majority(db, column, person):
    found = db.execute(
        f"SELECT {column} AS v, COUNT(*) AS n FROM messages WHERE person = ? AND {column} != '' "
        f"GROUP BY {column} ORDER BY n DESC LIMIT 1",
        (person,),
    ).fetchone()
    return found["v"] if found else ""


def rules_for(db, person):
    rows = db.execute("SELECT kind, lang, text FROM messages WHERE person = ?", (person,)).fetchall()
    if not rows:
        return {"person": person, "count": 0, "line": ""}
    count = len(rows)
    langs = {}
    for one in rows:
        if one["lang"]:
            langs[one["lang"]] = langs.get(one["lang"], 0) + 1
    langed = sum(langs.values()) or 1
    by_kind = {}
    for one in rows:
        by_kind.setdefault(one["kind"], []).append(len(words_of(one["text"])))
    lengths = {kind: {"p50": percentile(values, 0.5), "p90": percentile(values, 0.9), "n": len(values)} for kind, values in by_kind.items()}
    openers = {}
    greeted = 0
    capital = 0
    stops = 0
    lines = 0
    for one in rows:
        word = opener_of(one["text"])
        if word:
            openers[word] = openers.get(word, 0) + 1
            if word in GREETINGS:
                greeted += 1
        body = clean(one["text"]).strip()
        if body[:1].isupper():
            capital += 1
        if re.search(r"[^.]\.$", body):
            stops += 1
        if "\n" in body:
            lines += 1
    top = sorted(openers.items(), key=lambda pair: -pair[1])[:5]
    greetings = [{"word": word, "share": round(n / count, 2)} for word, n in top if word in GREETINGS]
    kind = max(by_kind, key=lambda key: len(by_kind[key]))
    main = lengths[kind]
    lang_text = ", ".join(f"{key} {round(100 * n / langed)}%" for key, n in sorted(langs.items(), key=lambda pair: -pair[1]))
    parts = [
        f"{count} messages, mostly {kind}" + (f", {lang_text}" if lang_text else ""),
        f"median {main['p50']} words, 90% under {main['p90']}",
        f"starts with a capital {round(100 * capital / count)}%",
        f"ends with a full stop {round(100 * stops / count)}%",
        f"greets {round(100 * greeted / count)}%"
        + (" (" + ", ".join(f"\"{one['word']}\"" for one in greetings) + ")" if greetings else ""),
    ]
    if lines:
        parts.append(f"more than one line {round(100 * lines / count)}%")
    return {
        "person": person,
        "count": count,
        "langs": langs,
        "lengths": lengths,
        "greetRate": round(greeted / count, 2),
        "openers": [{"word": word, "share": round(n / count, 2)} for word, n in top],
        "capital": round(capital / count, 2),
        "line": f"- {person}: " + "; ".join(parts),
    }


def lint(db, person, kind, text, off):
    found = []
    body = clean(text)
    person = resolve(db, person) if person else ""
    if "diacritics" not in off and DIACRITICS.search(body):
        found.append({"rule": "diacritics", "text": "it has č, ć, š, ž or đ, and the no-diacritics rule is on"})
    if "markdown" not in off:
        if re.search(r"\*\*[^*]+\*\*|__[^_]+__", body) or re.search(r"(?m)^\s{0,3}#{1,6}\s", body):
            found.append({"rule": "markdown", "text": "it has bold or a heading, and Slack messages of mine never do"})
        elif "—" in body:
            found.append({"rule": "markdown", "text": "it has an em dash (—), which I never type"})
    if "ai" not in off:
        lowered = body.lower()
        hit = next((one for one in AI_PHRASES if one in lowered), "")
        if hit:
            found.append({"rule": "ai", "text": f"\"{hit}\" sounds generated, not like me"})
    count = len(words_of(text))
    if "length" not in off and kind in KINDS:
        values = []
        if person:
            values = [len(words_of(one["text"])) for one in db.execute("SELECT text FROM messages WHERE person = ? AND kind = ?", (person, kind))]
        scope = person
        if len(values) < LENGTH_LEAST:
            lang = lang_of(text) or (majority(db, "lang", person) if person else "")
            sql = "SELECT text FROM messages WHERE kind = ?" + (" AND lang = ?" if lang else "")
            values = [len(words_of(one["text"])) for one in db.execute(sql, (kind, lang) if lang else (kind,))]
            scope = f"a {kind}"
        if len(values) >= LENGTH_LEAST:
            cap = max(LENGTH_FLOOR, int(math.ceil(percentile(values, 0.9) * 1.5)))
            if count > cap:
                found.append({"rule": "length", "text": f"{count} words, and I write at most about {cap} to {scope}"})
    if "greeting" not in off and person:
        rows = db.execute("SELECT text FROM messages WHERE person = ?", (person,)).fetchall()
        word = opener_of(text)
        if len(rows) >= THIN and word in GREETINGS:
            used = sum(1 for one in rows if opener_of(one["text"]) == word)
            if used == 0:
                found.append({"rule": "greeting", "text": f"it opens with \"{word}\", which I never use with {person}"})
    return found


def shown(row, score=None):
    item = {
        "id": row["id"],
        "ts": row["ts"],
        "kind": row["kind"],
        "person": row["person"],
        "lang": row["lang"],
        "text": row["text"][:SHOWN],
        "context": row["context_text"] or "",
        "contextAuthor": row["context_author"] or "",
    }
    if score is not None:
        item["score"] = round(float(score), 3)
    return item


def query(db, args, embedder_make):
    person = resolve(db, args.person)
    kind = args.kind or (majority(db, "kind", person) if person else "")
    if not kind and args.person:
        who = args.person.strip()
        kind = "channel" if who.startswith("#") else "mpim" if re.search(r",|&|\band\b", who) else "dm"
    lang = args.lang or (majority(db, "lang", person) if person else "")
    where = []
    values = []
    if person:
        where.append("person = ?")
        values.append(person)
    if kind:
        where.append("kind = ?")
        values.append(kind)
    if lang:
        where.append("lang IN (?, '')")
        values.append(lang)
    strict = where[:]
    strict_values = values[:]
    rows = db.execute("SELECT * FROM messages" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY ts DESC", values).fetchall()
    scope = "person" if person else "everyone"
    if len(rows) < 3 and person:
        where = [one for one in where if one != "person = ?"]
        values = [one for one in values if one != person]
        rows = db.execute("SELECT * FROM messages" + (" WHERE " + " AND ".join(where) if where else "") + " ORDER BY ts DESC", values).fetchall()
        scope = "relaxed"
    examples = []
    ranked = False
    embedder = embedder_make() if args.intent.strip() else None
    if embedder:
        usable = [one for one in rows if one["emb"] is not None and one["model"] == embedder.name]
        if usable:
            import numpy as np

            target = embedder.embed([args.intent.strip()], "query: ")[0]
            matrix = np.vstack([np.frombuffer(one["emb"], dtype=np.float32) for one in usable])
            scores = matrix @ target
            order = np.argsort(-scores)[: args.k]
            examples = [shown(usable[at], scores[at]) for at in order]
            ranked = True
    if not ranked:
        examples = [shown(one) for one in rows[: args.k]]
    taken = {one["id"] for one in examples}
    recent_rows = rows if scope != "relaxed" else db.execute(
        "SELECT * FROM messages WHERE " + " AND ".join(strict) + " ORDER BY ts DESC", strict_values
    ).fetchall() if strict else []
    recent = [shown(one) for one in recent_rows if one["id"] not in taken][: args.recent]
    corrections = []
    if person:
        corrections = [
            {"draft": one["draft_text"][:SHOWN], "sent": one["sent_text"][:SHOWN]}
            for one in db.execute(
                "SELECT draft_text, sent_text FROM corrections WHERE person = ? ORDER BY ts DESC LIMIT 3", (person,)
            )
        ]
    return {
        "who": args.person,
        "person": person,
        "kind": kind,
        "lang": lang,
        "scope": scope,
        "ranked": ranked,
        "examples": examples,
        "recent": recent,
        "corrections": corrections,
        "rules": rules_for(db, person)["line"] if person else "",
    }


def stats(db, folder, args):
    meta = meta_of(db)
    return {
        "messages": db.execute("SELECT COUNT(*) FROM messages").fetchone()[0],
        "embedded": db.execute("SELECT COUNT(*) FROM messages WHERE emb IS NOT NULL").fetchone()[0],
        "people": [dict(one, line=rules_for(db, one["person"])["line"]) for one in people(db)[: args.top]],
        "peopleCount": len(people(db)),
        "lastIngest": float(meta.get("last_ingest") or 0),
        "newestTs": float(meta.get("newest_ts") or 0),
        "isModel": has_model(model_dir(folder, args.model_dir)),
        "meta": meta,
        "denials": [
            dict(one)
            for one in db.execute("SELECT ts, person, kind, rule, substr(text, 1, 200) AS text FROM denials ORDER BY ts DESC LIMIT 5")
        ],
        "corrections": [
            dict(one)
            for one in db.execute(
                "SELECT ts, person, kind, substr(draft_text, 1, 200) AS draft, substr(sent_text, 1, 200) AS sent, loop_id AS loopId"
                " FROM corrections ORDER BY ts DESC LIMIT 5"
            )
        ],
    }


def same(a, b):
    return re.sub(r"\s+", " ", (a or "").strip()).lower() == re.sub(r"\s+", " ", (b or "").strip()).lower()


def fetch_model(path):
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
    from huggingface_hub import hf_hub_download

    private_dir(path)
    for name in MODEL_FILES:
        hf_hub_download(repo_id=MODEL_REPO, filename=name, local_dir=path, token=False)
    size = sum(os.path.getsize(os.path.join(path, name)) for name in MODEL_FILES)
    return {"isModel": has_model(path), "bytes": size, "path": path}


def smoke(model_path):
    if not has_model(model_path):
        return {"ok": False, "error": f"No model at {model_path}: run fetch-model first."}
    with tempfile.TemporaryDirectory() as folder:
        db = connect(folder)
        lines = [
            json.dumps({"ts": "1.000001", "channel_id": "D1", "kind": "dm", "person": "Test Person", "text": "the pull request is merged and deployed to staging"}),
            json.dumps({"ts": "2.000001", "channel_id": "D1", "kind": "dm", "person": "Test Person", "text": "lunch at noon tomorrow?"}),
            json.dumps({"ts": "3.000001", "channel_id": "D1", "kind": "dm", "person": "Test Person", "text": "moja macka spava cijeli dan"}),
        ]
        ingest(db, lines, "smoke")
        embedder = Embedder(model_path)
        embed_pending(db, embedder)
        args = argparse.Namespace(person="Test", kind="", lang="", intent="tell them the PR got merged and is on staging", k=3, recent=0)
        answer = query(db, args, lambda: embedder)
        first = answer["examples"][0]["text"] if answer["examples"] else ""
        return {"ok": answer["ranked"] and first.startswith("the pull request"), "first": first, "scores": [one.get("score") for one in answer["examples"]]}


def out(value):
    sys.stdout.write(json.dumps(value, ensure_ascii=False) + "\n")


def run(args):
    folder = style_dir(args.dir)
    private_dir(folder)
    if args.command == "fetch-model":
        return fetch_model(model_dir(folder, args.model_dir))
    if args.command == "smoke":
        return smoke(model_dir(folder, args.model_dir))
    db = connect(folder)
    make = lambda: embedder_for(args)
    if args.command == "ingest":
        result = ingest(db, sys.stdin.read().splitlines(), args.source)
        pairs = [pair.split("=", 1) for pair in args.meta if "=" in pair]
        if pairs:
            set_meta(db, pairs)
        embedder = None if args.no_embed or result["added"] == 0 else make()
        result["embedded"] = embed_pending(db, embedder, 2000) if embedder else 0
        return result
    if args.command == "embed":
        if args.reset:
            db.execute("UPDATE messages SET emb = NULL, model = NULL")
            db.commit()
        embedder = make()
        if not embedder:
            return {"error": "The model is not downloaded yet."}
        done = embed_pending(db, embedder, args.limit)
        return {"embedded": done, "pending": pending_count(db, embedder.name)}
    if args.command == "query":
        return query(db, args, make)
    if args.command == "rules":
        if args.person:
            person = resolve(db, args.person)
            return rules_for(db, person) if person else {"person": "", "count": 0, "line": ""}
        return {"people": [rules_for(db, one["person"]) for one in people(db)[: args.top]]}
    if args.command == "lint":
        text = sys.stdin.read()
        off = {one for one in args.off.split(",") if one}
        found = lint(db, args.person, args.kind, text, off)
        if found and args.record:
            person = resolve(db, args.person) or args.person
            db.executemany(
                "INSERT INTO denials(ts, person, kind, rule, text) VALUES(?,?,?,?,?)",
                [(time.time(), person, args.kind, one["rule"], text[:SHOWN]) for one in found],
            )
            db.commit()
        return {"findings": found}
    if args.command == "correction":
        body = json.loads(sys.stdin.read() or "{}")
        draft = str(body.get("draft") or "")
        sent = str(body.get("sent") or "")
        if not sent.strip() or same(draft, sent):
            return {"saved": 0}
        person = resolve(db, args.person) or args.person
        db.execute(
            "INSERT INTO corrections(ts, person, kind, draft_text, sent_text, loop_id) VALUES(?,?,?,?,?,?)",
            (time.time(), person, args.kind, draft[:4000], sent[:4000], args.loop_id),
        )
        db.commit()
        return {"saved": 1}
    if args.command == "stats":
        return stats(db, folder, args)
    if args.command == "delete":
        if args.id:
            gone = db.execute("DELETE FROM messages WHERE id = ?", (args.id,)).rowcount
        elif args.person:
            gone = db.execute("DELETE FROM messages WHERE person = ?", (args.person,)).rowcount
            db.execute("DELETE FROM corrections WHERE person = ?", (args.person,))
            db.execute("DELETE FROM denials WHERE person = ?", (args.person,))
        else:
            return {"error": "Name --person or --id."}
        db.commit()
        db.execute("VACUUM")
        return {"deleted": gone}
    if args.command == "meta":
        pairs = [pair.split("=", 1) for pair in args.set if "=" in pair]
        if pairs:
            set_meta(db, pairs)
        return meta_of(db)
    return {"error": f"Unknown command {args.command}"}


def parser():
    top = argparse.ArgumentParser(prog="voice.py")
    top.add_argument("--dir", default="")
    top.add_argument("--model-dir", default="")
    sub = top.add_subparsers(dest="command", required=True)
    one = sub.add_parser("ingest")
    one.add_argument("--no-embed", action="store_true")
    one.add_argument("--source", default="sync", choices=["backfill", "sync", "edit"])
    one.add_argument("--meta", action="append", default=[])
    one = sub.add_parser("embed")
    one.add_argument("--all", dest="reset", action="store_true")
    one.add_argument("--limit", type=int, default=3000)
    one = sub.add_parser("query")
    one.add_argument("--person", default="")
    one.add_argument("--kind", default="", choices=["", *KINDS])
    one.add_argument("--lang", default="", choices=["", "bs", "en"])
    one.add_argument("--intent", default="")
    one.add_argument("--k", type=int, default=6)
    one.add_argument("--recent", type=int, default=4)
    one = sub.add_parser("rules")
    one.add_argument("--person", default="")
    one.add_argument("--top", type=int, default=12)
    one = sub.add_parser("lint")
    one.add_argument("--person", default="")
    one.add_argument("--kind", default="dm", choices=list(KINDS))
    one.add_argument("--off", default="")
    one.add_argument("--record", action="store_true")
    one = sub.add_parser("correction")
    one.add_argument("--person", default="")
    one.add_argument("--kind", default="dm")
    one.add_argument("--loop-id", default="")
    one = sub.add_parser("stats")
    one.add_argument("--top", type=int, default=40)
    one = sub.add_parser("delete")
    one.add_argument("--person", default="")
    one.add_argument("--id", default="")
    one = sub.add_parser("meta")
    one.add_argument("--set", action="append", default=[])
    sub.add_parser("fetch-model")
    sub.add_parser("smoke")
    sub.add_parser("selftest")
    return top


class VoiceTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.db = connect(os.path.join(self.folder, "style"))
        EMBEDDER["make"] = FakeEmbedder

    def tearDown(self):
        EMBEDDER["make"] = None
        self.db.close()

    def feed(self, rows, source="backfill"):
        return ingest(self.db, [json.dumps(one) for one in rows], source)

    def row(self, ts, text, person="Sam Doe", kind="dm", **extra):
        return {"ts": f"{ts}.000100", "channel_id": "D0SAM" if kind == "dm" else "C0ROOM", "kind": kind, "person": person, "text": text, **extra}

    def args(self, **over):
        base = dict(person="", kind="", lang="", intent="", k=3, recent=2)
        base.update(over)
        return argparse.Namespace(**base)

    def test_private_store(self):
        folder = os.path.join(self.folder, "style")
        self.assertEqual(os.stat(folder).st_mode & 0o777, 0o700)
        self.assertEqual(os.stat(os.path.join(folder, "style.db")).st_mode & 0o777, 0o600)

    def test_ingest_dedupes_and_skips_bad_rows(self):
        first = self.feed([self.row(1, "vidi ovo"), self.row(2, "on it"), {"ts": "x", "kind": "dm"}])
        self.assertEqual(first, {"added": 2, "skipped": 1})
        again = self.feed([self.row(1, "vidi ovo")])
        self.assertEqual(again["added"], 0)
        self.assertEqual(meta_of(self.db)["newest_ts"], "2.0001")

    def test_language(self):
        self.assertEqual(lang_of("kad imas vremena, mozes pogledat ovo"), "bs")
        self.assertEqual(lang_of("can you review this when you have a minute"), "en")
        self.assertEqual(lang_of("može"), "bs")
        self.assertEqual(lang_of("ok"), "")

    def test_query_filters_ranks_and_relaxes(self):
        self.feed([
            self.row(1, "the build is green now, can you review the fix"),
            self.row(2, "lunch tomorrow at noon?"),
            self.row(3, "pushed the migration fix, review when you can"),
            self.row(4, "pogledaj ovo kad imas vremena", person="Ena Kos"),
            self.row(5, "who has the release notes", person="#team", kind="channel"),
        ])
        embedder = FakeEmbedder()
        embed_pending(self.db, embedder)
        answer = query(self.db, self.args(person="sam", intent="review the fix"), lambda: embedder)
        self.assertEqual(answer["person"], "Sam Doe")
        self.assertEqual(answer["kind"], "dm")
        self.assertTrue(answer["ranked"])
        self.assertIn("review", answer["examples"][0]["text"])
        self.assertTrue(all(one["person"] == "Sam Doe" for one in answer["examples"]))
        thin = query(self.db, self.args(person="Ena", intent="pogledaj"), lambda: embedder)
        self.assertEqual(thin["scope"], "relaxed")
        self.assertTrue(any(one["person"] != "Ena Kos" for one in thin["examples"]))
        self.assertTrue(all(one["kind"] == "dm" for one in thin["examples"]))
        plain = query(self.db, self.args(person="Sam Doe", intent="review"), lambda: None)
        self.assertFalse(plain["ranked"])
        self.assertEqual(plain["examples"][0]["text"], "pushed the migration fix, review when you can")

    def test_person_matching(self):
        self.feed([self.row(1, "a b", person="Sam Doe"), self.row(2, "c d", person="Sam Doe, Ena Kos", kind="mpim")])
        self.assertEqual(resolve(self.db, "Sam"), "Sam Doe")
        self.assertEqual(resolve(self.db, "sam doe"), "Sam Doe")
        self.assertEqual(resolve(self.db, "Ena and Sam"), "Sam Doe, Ena Kos")
        self.assertEqual(resolve(self.db, "Nobody"), "")

    def test_lint_rules(self):
        self.feed([self.row(at, f"hey sam short note number {at}") for at in range(1, 11)])
        self.assertEqual([one["rule"] for one in lint(self.db, "Sam", "dm", "moze sutra", set())], [])
        self.assertEqual(lint(self.db, "Sam", "dm", "može sutra", set())[0]["rule"], "diacritics")
        self.assertEqual(lint(self.db, "Sam", "dm", "može sutra", {"diacritics"}), [])
        self.assertEqual(lint(self.db, "Sam", "dm", "**done** with it", set())[0]["rule"], "markdown")
        self.assertEqual(lint(self.db, "Sam", "dm", "done — merged", set())[0]["rule"], "markdown")
        self.assertEqual(lint(self.db, "Sam", "dm", "feel free to ping me", set())[0]["rule"], "ai")
        long = " ".join(["word"] * 40)
        self.assertEqual(lint(self.db, "Sam", "dm", long, set())[0]["rule"], "length")
        self.assertEqual(lint(self.db, "Sam", "dm", " ".join(["word"] * 15), set()), [])
        self.assertEqual(lint(self.db, "Sam", "dm", "hi sam, merged", set())[0]["rule"], "greeting")
        self.assertEqual(lint(self.db, "Sam", "dm", "hey sam, merged", set()), [])
        self.assertEqual(lint(self.db, "Sam", "dm", "see <https://x.io/ć|link> and `čćš`", set()), [])

    def test_thin_person_skips_greeting(self):
        self.feed([self.row(1, "ok", person="New Guy")])
        self.assertEqual(lint(self.db, "New Guy", "dm", "hi there, merged", set()), [])

    def test_rules_line(self):
        self.feed([self.row(at, "hey sam all good" if at % 2 else "Merged it.") for at in range(1, 7)])
        rules = rules_for(self.db, "Sam Doe")
        self.assertEqual(rules["count"], 6)
        self.assertIn("greets 50%", rules["line"])
        self.assertIn("\"hey\"", rules["line"])
        self.assertEqual(rules["lengths"]["dm"]["p90"], 4)

    def test_corrections_and_delete(self):
        self.feed([self.row(1, "a b"), self.row(2, "x y", person="Ena Kos")])
        self.db.execute(
            "INSERT INTO corrections(ts, person, kind, draft_text, sent_text, loop_id) VALUES(1, 'Sam Doe', 'dm', 'Hi Sam!', 'sam ok', 'd1')"
        )
        self.db.commit()
        answer = query(self.db, self.args(person="Sam"), lambda: None)
        self.assertEqual(answer["corrections"], [{"draft": "Hi Sam!", "sent": "sam ok"}])
        args = parser().parse_args(["--dir", os.path.join(self.folder, "style"), "delete", "--person", "Sam Doe"])
        self.assertEqual(run(args)["deleted"], 1)
        args = parser().parse_args(["--dir", os.path.join(self.folder, "style"), "delete", "--id", "D0SAM:2.000100"])
        self.assertEqual(run(args)["deleted"], 1)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM messages").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM corrections").fetchone()[0], 0)

    def test_stats_and_reembed(self):
        self.feed([self.row(1, "a b"), self.row(2, "c d")])
        args = parser().parse_args(["--dir", os.path.join(self.folder, "style"), "embed", "--all"])
        self.assertEqual(run(args), {"embedded": 2, "pending": 0})
        args = parser().parse_args(["--dir", os.path.join(self.folder, "style"), "stats"])
        found = run(args)
        self.assertEqual(found["messages"], 2)
        self.assertEqual(found["embedded"], 2)
        self.assertEqual(found["people"][0]["person"], "Sam Doe")


def main():
    args = parser().parse_args()
    if args.command == "selftest":
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(VoiceTest)
        result = unittest.TextTestRunner(stream=sys.stderr, verbosity=1).run(suite)
        out({"ok": result.wasSuccessful(), "run": result.testsRun, "failed": len(result.failures) + len(result.errors)})
        return 0 if result.wasSuccessful() else 1
    try:
        value = run(args)
    except Exception as error:
        out({"error": f"{type(error).__name__}: {error}"[:400]})
        return 2
    out(value)
    return 2 if isinstance(value, dict) and "error" in value and len(value) == 1 else 0


if __name__ == "__main__":
    sys.exit(main())
