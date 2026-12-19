---
trello: https://trello.com/c/KuWUThei
status: partial
---

# Error Handling

**Status (2026-12-19):** Partly done. (1) #162 shows effect-param errors under each field, and #169 marks bad slot costs; other fields and the header summary are not done. (2) Copy, Export and Import run the boot validator, but only when clicked. (3) Not done: no live validation, red tab or link to the field.

1. Do the error handling format of slots in attacks and pacts in other parts. In the slots if there is an eror it will write under the field itself and not in the header when you copy or export, lets do it for others fields as well. And in the header just will write that there is errors.
2. Editor doesn't run the boot validator, so a cross-entity rule like "can never be held" only surfaces at server start. Pre-existing design and out of this PR's scope, but the natural next step for the editor.
3. Currently, if there’s an error, the error is shown in the field that’s erroneous. This is great; the issues are that we don’t see the errors until we try to “copy json”, and in addition if we changed a field and then switched to another tab, we won’t see the erroneous field and it’s hard to trace it… perhaps we should paint the erroneous tab in red, and perhaps we should point directly (e.g. via hyperlink) to the erroneous field.
