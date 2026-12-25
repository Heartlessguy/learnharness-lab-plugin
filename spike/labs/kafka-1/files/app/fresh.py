import sys
import time

path = sys.argv[1]
limit = float(sys.argv[2]) if len(sys.argv) > 2 else 8
try:
    with open(path) as f:
        age = time.time() - float(f.read().strip())
except (OSError, ValueError):
    print(f"{path}: nothing yet")
    sys.exit(1)
print(f"last event {age:.1f}s ago")
sys.exit(0 if age <= limit else 1)
