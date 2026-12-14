---
'@shieldedtech/moth-wallet': patch
---

Fix the DUST "Full in…" estimate when some of the wallet's DUST is already at its cap. Capacity that is full generates nothing more, so the estimate now counts only the capacity still filling. A wallet with full DUST from one source and newly registered NIGHT was told a much shorter wait than the new NIGHT needs.
