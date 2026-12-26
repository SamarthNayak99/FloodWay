# Kuttanad exercise acceptance cases

Every case uses synthetic data. Keep the exercise clock separate from the computer clock. Only the analyst can advance exercise time. Historical inspection is read-only.

## East hall

1. At revision 1 there are eight locations, three requests, two trucks and 120 kits. The depot has paths of 18 and 34 minutes to East hall. Only Truck 1 can carry the full 80 kits.
2. Plan and approve the first route. At revision 3, 80 kits are reserved and 40 are free. North clinic needs 43.
3. Advance the exercise by 60 minutes. The radar becomes available. Viewing the layer does not change the road status.
4. Screen the candidate water on the short segment as analyst. At revision 5 the delivery is held, the reservation survives and the 34-minute alternative is available.
5. Replan and approve, depart and confirm arrival. Queue a receipt locally. Only server acceptance changes inventory. Repeating the same receipt must leave 40 recorded, none reserved and exactly one receipt in the journal.
6. Review revisions 4 and 5 while current is 10. A replay at 4 must never show the later warning. Do not mix a historical district with current fleet or route reads.

## Independent regressions

- Close the short segment after driver departure. From Canal fork the detour takes 30 minutes. From East ramp there is no verified route. Retain all 80 reserved kits in either case.
- With only 80 kits in the planner fixture, nearest-first leaves 80 priority-one kits unmet. Priority-first allocates all 80 to East hall. Both reads leave stock unchanged.
- A stale command requires review. A lost response allows an identical retry. Repeating a successful request with an altered body and the same key must fail.
- Loss of WebGL, atlas files or one analysis read must not erase other authorized information. No remote tiles or credentials in exports.
- A partial receipt of 70 against 80 leaves 10 outstanding. Preserve the original policy for older journals. Under the optional custody policy the loaded balance must remain unavailable until resolved.
