import sys
from pathlib import Path

# Make `import bip4444_agent` work when pytest runs from anywhere.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
