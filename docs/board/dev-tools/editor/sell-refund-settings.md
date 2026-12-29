# Edit the sell refund in the editor

The mode's `sellRefund` (`rate`, `max`) in a tree file can only be changed by hand-editing the JSON: the `/dev.html` editor has no control for it. A `generatorRefund` effect in a mode without `sellRefund` (or with `max` equal to `rate`) fails boot, and the editor gives no way to fix that.

Add a small Sell refund section to the Generators view: base rate and cap, both in `(0, 1)` with `rate ≤ max`, matching the tree schema and `validateModeDefinition`.
