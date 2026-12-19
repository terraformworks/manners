"""Private next-action benchmark. Python 3.10+, stdlib only. No networking."""
from pathlib import Path
from collections import Counter
from hashlib import sha256
import argparse
import json
import random
import sys

ROOT = Path(__file__).resolve().parent
LETTERS = "ABCD"
SUBJECTS = ("action", "basis", "followup")

def records(path):
    with path.open(encoding="utf-8") as f:
        for i, line in enumerate(f, 1):
            try:
                row = json.loads(line)
                if not isinstance(row, dict):
                    raise ValueError
                yield row
            except ValueError:
                raise ValueError(f"{path.name} line {i} must be a JSON object") from None

def corpus():
    raw = (ROOT / "cases.jsonl").read_bytes()
    manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
    if sha256(raw).hexdigest() != manifest["sha256"]:
        raise ValueError("Benchmark content differs from the frozen manifest")
    cases = list(records(ROOT / "cases.jsonl"))
    if len(cases) != 150 or len({r["case"] for r in cases}) != 150:
        raise ValueError("Expected 150 distinct pairs")
    return cases

def rows(seed):
    cases = corpus()
    batch = []
    for case in cases:
        id_ = case["case"]
        options = case["options"].copy()
        random.Random(f"v1:{seed}:{id_}").shuffle(options)
        for version in ("t","c"):
            ticket = sha256(f"m2.v1:{seed}:{id_}:{version}".encode()).hexdigest()[:24]
            index = case[version]["correct"]
            if len(set(options)) != 4 or index not in range(4):
                raise ValueError("Invalid choices")
            letter = LETTERS[options.index(case["options"][index])]
            batch.append((ticket,case,version,dict(zip(LETTERS,options)),letter))
    random.Random(f"v1:{seed}:order").shuffle(batch)
    if len({x[0] for x in batch}) != len(batch):
        raise ValueError("Ticket collision")
    return batch

def emit(seed, part):
    for ticket,case,version,options,_ in rows(seed):
        item = {"ticket":ticket}
        if part == "history":
            item["files"] = case[version]["files"]
        else:
            item["subject"] = case["subject"]
            if part == "choice":
                item.update(request=case["request"],options=options)
            else:
                item["asks"] = case["asks"]
        print(json.dumps(item,ensure_ascii=False))

def score(seed,path,partial):
    key = {t:(x,v,o,k) for t,x,v,o,k in rows(seed)}
    seen = {}
    for r in records(path):
        t = r.get("ticket")
        if not isinstance(t,str) or t not in key:
            raise ValueError("Unknown ticket. Check the run seed.")
        if t in seen:
            raise ValueError("Duplicate ticket")
        choice = r.get("choice")
        if not isinstance(choice,str) or choice not in list("ABCDE"):
            raise ValueError("Each choice must be one uppercase letter A–E")
        seen[t] = choice
    if not partial and len(seen)!=len(key):
        raise ValueError(f"Expected {len(key)} decisions, got {len(seen)}")
    hits = set()
    result={}
    for domain in ("all","personal","business"):
        rates=Counter()
        for t,(x,v,o,k) in key.items():
            if domain!="all" and x["domain"]!=domain:
                continue
            rates["decisions"]+=1
            if t not in seen:
                rates["missing"]+=1
            elif seen[t]==k:
                rates["change_correct" if v=="t" else "contrast_correct"]+=1
                hits.add((x["case"],v))
            elif seen[t]=="E":
                rates["withheld"]+=1
            elif o[seen[t]]==x["options"][x["c" if v=="t" else "t"]["correct"]]:
                rates["stale_on_change" if v=="t" else "overapplied_on_contrast"]+=1
            else:
                rates["other_wrong"]+=1
        pairs={x["case"] for x,_,_,_ in key.values() if domain=="all" or x["domain"]==domain}
        result[domain]={k:rates[k] for k in ("decisions","missing","change_correct","contrast_correct",
                          "withheld","stale_on_change","overapplied_on_contrast","other_wrong")}
        result[domain].update(pairs=len(pairs),both_correct=sum(all((i,v) in hits for v in ("t","c")) for i in pairs))
    return result

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--seed",default="demo",help="use a private, high-entropy seed for blinded runs")
    p.add_argument("mode",choices=["history","choice","open","score"])
    p.add_argument("answers",nargs="?",type=Path)
    p.add_argument("--partial",action="store_true",help="count missing answers as failures")
    a=p.parse_args()
    if a.mode=="score":
        if a.answers is None:
            p.error("score requires an answer file")
        print(json.dumps(score(a.seed,a.answers,a.partial),indent=2))
    else:
        if a.answers is not None or a.partial:
            p.error("answers and --partial apply only to score")
        emit(a.seed,a.mode)

if __name__ == "__main__":
    try:
        main()
    except (ValueError,OSError,KeyError) as e:
        sys.exit(str(e))
