import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import * as Location from "expo-location";
import { locationAllowed, type District } from "./queue";
import { searchRoads, segmentName } from "./trip";
import { Action, s } from "./ui";

export function Report({
  data,
  busy,
  submit,
}: {
  data: District;
  busy: boolean;
  submit: (edge: string, reason: string, gps: boolean) => void;
}) {
  const [query, search] = useState("");
  const [reason, edit] = useState("");
  const [gps, setGps] = useState(false);
  const [asking, setAsking] = useState(false);
  const [denied, setDenied] = useState(false);
  const selected = data.edges.find((e) => e.id === query.trim());
  const options = selected ? [selected] : searchRoads(data, query);
  async function consent() {
    if (gps) {
      setGps(false);
      return;
    }
    setAsking(true);
    const allowed = await locationAllowed(
      Location.requestForegroundPermissionsAsync,
    );
    setAsking(false);
    setGps(allowed);
    setDenied(!allowed);
  }
  return (
    <View style={s.group}>
      <Text style={s.title} accessibilityRole="header">
        Road warning
      </Text>
      <Text style={s.copy}>Choose a direction or enter its segment ID.</Text>
      <TextInput
        style={s.input}
        editable={!busy}
        accessibilityLabel="Segment"
        autoCapitalize="none"
        placeholder="Search places or segment ID"
        autoCorrect={false}
        value={query}
        onChangeText={search}
      />
      {options.map((edge) => (
        <Pressable
          key={edge.id}
          onPress={() => search(selected ? "" : edge.id)}
          accessibilityRole="radio"
          accessibilityState={{ checked: edge.id === selected?.id }}
          accessibilityLabel={edge.id + " road, " + segmentName(data, edge)}
          style={[s.card, edge.id === selected?.id && s.selected]}
        >
          <Text style={s.copy}>{segmentName(data, edge)}</Text>
          <Text style={s.meta}>
            {edge.id} ·{" "}
            {selected ? "Selected · Tap to clear" : "Select segment"}
          </Text>
        </Pressable>
      ))}
      {!options.length && (
        <Text style={s.amber}>No matching roads. Check the segment ID.</Text>
      )}
      <Text style={s.subhead}>What happened?</Text>
      <TextInput
        style={s.input}
        editable={!busy}
        accessibilityLabel="Incident"
        placeholder="Fictional incident"
        value={reason}
        maxLength={160}
        onChangeText={edit}
      />
      <Text style={s.meta}>
        Optional consent drill. Only simulated East ramp coordinates can be
        attached. No device coordinates are collected.
      </Text>
      <Action
        title={gps ? "Remove exercise location" : "Check GPS consent"}
        variant="secondary"
        disabled={busy || asking}
        onPress={consent}
      />
      {denied && (
        <Text style={s.amber} accessibilityLiveRegion="polite">
          GPS unavailable. Manual reporting still works.
        </Text>
      )}
      {gps && (
        <Text style={s.linkText}>Simulated East ramp location selected.</Text>
      )}
      <Action
        title="Queue warning"
        disabled={busy || asking || !selected || !reason.trim()}
        onPress={() => selected && submit(selected.id, reason.trim(), gps)}
      />
    </View>
  );
}
