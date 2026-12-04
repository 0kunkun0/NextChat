import glob
import os
import transformers

chat_tokenizer_dir = "./"
tokenizer = transformers.AutoTokenizer.from_pretrained(
    chat_tokenizer_dir, trust_remote_code=True
)

def disk_size(path):
    return os.stat(path).st_size

total_tokens = 0
total_size = 0
for path in sorted(glob.glob("../*.md")):
    with open(path, "r", encoding="utf-8") as f:
        text = f.read()
    n = len(tokenizer.encode(text, add_special_tokens=False))
    m = disk_size(path)
    print(f"{path}: {n} tokens")
    print(f"{path}: {m} bytes")
    total_tokens += n
    total_size += m

print(f"\nTotal: {total_tokens} tokens, {total_size} bytes across {len(glob.glob('*.md'))} files")
