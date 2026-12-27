import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { type District, type Entry } from "./queue";
import { nextAction, place, receiptAmount, type Request } from "./trip";
import { Action, Notice, s } from "./ui";

type TripProps = {
  data: District;
  order: Request;
  drafts: Entry[];
  online: boolean;
  busy: boolean;
  move: (id: string, location?: string) => void;
  photo: (id: string) => void;
  onReceipt: (id: string) => void;
  openOutbox: () => void;
};

function Checkpoint({
  data,
  order,
  drafts,
  busy,
  online,
  move,
  onReceipt,
  openOutbox,
}: TripProps) {
  const trip = data.deliveries[order.id];
  const next = nextAction(data, order, drafts);
  if (trip.state === "held")
    return (
      <Notice
        alert
        title="On hold"
        detail="Wait for the coordinator to approve a revised plan. Do not move or record a receipt."
      />
    );
  if (next.action === "outbox")
    return (
      <Action
        variant="secondary"
        title="Review queued receipt"
        onPress={openOutbox}
      />
    );
  if (next.action === "receipt")
    return (
      <Action
        title={next.followUp ? "Record follow-up receipt" : "Record receipt"}
        disabled={busy}
        onPress={() => onReceipt(order.id)}
      />
    );
  if (next.action === "depart" || next.action === "position") {
    const target = next.action === "position" ? next.target : undefined;
    return (
      <View style={s.group}>
        {target && (
          <View style={s.compact}>
            <Text style={s.meta}>Next checkpoint</Text>
            <Text style={s.subhead}>{place(data, target)}</Text>
          </View>
        )}
        {drafts.length > 0 ? (
          <Action
            title="Resolve outbox before moving"
            variant="secondary"
            onPress={openOutbox}
          />
        ) : (
          <>
            {!online && (
              <Text style={s.amber}>
                Sync online before confirming movement.
              </Text>
            )}
            <Action
              title={
                target
                  ? "Confirm position at " + place(data, target)
                  : "Confirm departure online"
              }
              disabled={busy || !online}
              onPress={() => move(order.id, target)}
            />
          </>
        )}
      </View>
    );
  }
  if (trip.state === "received")
    return (
      <Notice
        title="Receipt confirmed"
        detail={
          (trip.received ?? order.kits) + " kits received at destination."
        }
      />
    );
  if (trip.state === "partial")
    return (
      <Text style={s.amber}>
        Follow-up required. Contact the coordinator before delivering any
        remaining kits.
      </Text>
    );
  return (
    <Text style={s.meta}>
      Wait for an updated assignment from the coordinator.
    </Text>
  );
}

export function Assignment(props: TripProps) {
  const { data, order, busy, online, photo } = props;
  const trip = data.deliveries[order.id];
  return (
    <View style={s.card}>
      <View style={s.compact}>
        <Text style={s.eyebrow}>
          {trip.truck_id.replace("truck-", "Truck ")} / {order.id}
        </Text>
        <Text style={s.title} accessibilityRole="header">
          {place(data, order.destination)}
        </Text>
        <Text style={s.copy}>
          {order.kits} water kits · {trip.state}
        </Text>
      </View>
      <View style={s.compact}>
        <Text style={s.meta}>Last confirmed position</Text>
        <Text style={s.subhead}>{place(data, trip.location)}</Text>
      </View>
      {trip.state === "partial" && (
        <Notice
          alert
          title="Partial receipt"
          detail={
            String(trip.received ?? 0) +
            " received · " +
            String(trip.outstanding ?? order.kits - (trip.received ?? 0)) +
            " outstanding."
          }
        />
      )}
      <Checkpoint {...props} />
      <Action
        variant="secondary"
        title="Upload fictional JPEG privately"
        disabled={!online || busy}
        onPress={() => photo(order.id)}
      />
    </View>
  );
}

export function Receipt({
  data,
  order,
  limit,
  followUp,
  busy,
  submit,
  back,
}: {
  data: District;
  order: Request;
  limit: number;
  followUp: boolean;
  busy: boolean;
  submit: (amount: number) => void;
  back: () => void;
}) {
  const [amount, setAmount] = useState(String(limit));
  const value = receiptAmount(amount, limit);
  return (
    <View style={s.group}>
      <Text style={s.eyebrow}>
        {followUp ? "Follow-up receipt" : "Delivery receipt"} · v{data.version}
      </Text>
      <Text style={s.title} accessibilityRole="header">
        {place(data, order.destination)}
      </Text>
      <Text style={s.copy}>
        {limit} {followUp ? "outstanding" : "assigned"} kits
      </Text>
      <Text style={s.subhead}>Kits received</Text>
      <TextInput
        style={s.input}
        keyboardType="number-pad"
        accessibilityLabel="Kits received"
        value={amount}
        selectTextOnFocus
        editable={!busy}
        onChangeText={setAmount}
      />
      {value === null ? (
        <Text style={s.danger} accessibilityRole="alert">
          Enter a whole number between 1 and {limit}.
        </Text>
      ) : (
        value < limit && (
          <Text style={s.amber}>
            {limit - value} kits will remain outstanding.
          </Text>
        )
      )}
      <Text style={s.copy}>
        Save on this device. The district updates when the server accepts the
        receipt.
      </Text>
      <Action
        title="Queue receipt"
        disabled={busy || value === null}
        onPress={() => value !== null && submit(value)}
      />
      <Action title="Back to trips" variant="secondary" onPress={back} />
    </View>
  );
}
