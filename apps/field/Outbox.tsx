import { Alert, Text, View } from "react-native";
import type { District, Draft, Entry } from "./queue";
import { place } from "./trip";
import { Action, Notice, s } from "./ui";

function draftSummary(data: District, draft: Draft) {
  if (draft.action === "report") return draft.edge_id + " · " + draft.reason;
  const order = data.requests.find((r) => r.id === draft.request_id);
  return (
    (order ? place(data, order.destination) : draft.request_id) +
    " · " +
    draft.kits +
    " kits"
  );
}
function latest(data: District, draft: Draft) {
  if (draft.action === "report")
    return (
      draft.edge_id +
      " · " +
      (data.statuses?.[draft.edge_id] ?? "Status unavailable")
    );
  const trip = data.deliveries[draft.request_id];
  return trip
    ? trip.state +
        " · " +
        (trip.received ?? 0) +
        " received · " +
        place(data, trip.location)
    : "Assignment unavailable";
}

export function Outbox({
  data,
  items,
  busy,
  sending,
  accepted,
  online,
  discard,
}: {
  data: District;
  items: Entry[];
  busy: boolean;
  sending?: string;
  accepted: Draft[];
  online: boolean;
  discard: (id: string) => void;
}) {
  return (
    <View style={s.group}>
      <Text style={s.title} accessibilityRole="header">
        Outbox
      </Text>
      <Text style={s.copy}>
        {items.length
          ? "Saved on this device. Sync to confirm each item with the district."
          : "No unsent drafts."}
      </Text>
      {items.map(({ draft, status }) => (
        <View key={draft.key} style={s.card}>
          <Text style={s.eyebrow}>
            {sending === draft.key ? "Sending" : status} · {draft.action} · v
            {draft.version}
          </Text>
          <Text style={s.subhead}>{draftSummary(data, draft)}</Text>
          {status === "conflict" && (
            <>
              <Notice
                alert
                title={
                  (online ? "Latest assignment" : "Last saved assignment") +
                  " · v" +
                  data.version
                }
                detail={latest(data, draft)}
              />
              <Text style={s.copy}>
                This draft needs review. Compare the details and re-enter only
                if still valid.
              </Text>
              <Action
                title="Discard draft after review"
                variant="danger"
                disabled={!online || busy}
                onPress={() =>
                  Alert.alert(
                    "Discard this draft?",
                    draftSummary(data, draft),
                    [
                      { text: "Keep", style: "cancel" },
                      {
                        text: "Discard",
                        style: "destructive",
                        onPress: () => discard(draft.key),
                      },
                    ],
                  )
                }
              />
            </>
          )}
        </View>
      ))}
      {accepted.map((draft) => (
        <Notice
          key={draft.key}
          title={
            draft.action === "receipt"
              ? "Receipt acknowledged"
              : "Report acknowledged"
          }
          detail={draftSummary(data, draft)}
        />
      ))}
    </View>
  );
}
