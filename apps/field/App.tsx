import { useEffect, useState, useRef } from "react";
import {
  SafeAreaView,
  ScrollView,
  View,
  Text,
  TextInput,
  Button,
  StyleSheet,
  ActivityIndicator,
  Alert,
} from "react-native";
import { openDatabaseSync } from "expo-sqlite";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import * as Picker from "expo-image-picker";
import {
  canRequeue,
  retryGateway,
  outbox,
  locationAllowed,
  type District,
  type Entry,
} from "./queue";

const endpoint = process.env.EXPO_PUBLIC_API_URL ?? "http://127.0.0.1:8000";
const db = openDatabaseSync("field.sqlite");
type Queue = ReturnType<typeof outbox>;
const key = () => Crypto.randomUUID();

export default function App() {
  const [token, setToken] = useState("");
  const [session, signIn] = useState<{ token: string; queue: Queue }>();
  const [error, setError] = useState("");
  async function login() {
    if (
      !/^(https:\/\/[^/?#@]+|http:\/\/(127\.0\.0\.1|localhost|10\.0\.2\.2)(:\d+)?)$/.test(
        endpoint,
      )
    )
      return setError("Configure a private HTTPS endpoint.");
    try {
      const credential = token.trim();
      const digest = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        JSON.stringify([endpoint, credential]),
      );
      signIn({ token: credential, queue: outbox(db, digest) });
      setToken("");
      setError("");
    } catch {
      setError("Cannot unlock the local exercise.");
    }
  }
  return (
    <SafeAreaView style={s.page}>
      <ScrollView
        contentContainerStyle={s.body}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={s.badge}>FLOODWAY / SIMULATED DATA</Text>
        <Text style={s.title}>Field assignments</Text>
        {session ? (
          <Field {...session} logout={() => signIn(undefined)} />
        ) : (
          <>
            <Text>
              Use a driver token for this training exercise. Only fictional
              reports and photos are permitted.
            </Text>
            <TextInput
              secureTextEntry
              accessibilityLabel="Driver token"
              placeholder="Driver token"
              value={token}
              onChangeText={setToken}
              style={s.input}
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Button
              title="Open assignments"
              disabled={!token.trim()}
              onPress={login}
            />
            <Text accessibilityRole="alert">{error}</Text>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
function Field({
  token,
  queue,
  logout,
}: {
  token: string;
  queue: Queue;
  logout: () => void;
}) {
  const [data, setData] = useState(queue.cached);
  const [items, setItems] = useState(queue.pending);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, say] = useState("");
  const [online, connect] = useState(false);
  const [edge, setEdge] = useState("");
  const [reason, setReason] = useState("");
  const [gps, setGps] = useState(false);
  const [kits, setKits] = useState<Record<string, string>>({});
  async function send(path: string, body?: object, image?: Blob) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(endpoint + "/v1/" + path, {
        method: body || image ? "POST" : "GET",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": image ? "image/jpeg" : "application/json",
        },
        body: image ?? (body ? JSON.stringify(body) : undefined),
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 401 || response.status === 403) {
        setData(undefined);
        queue.invalidate();
        throw Error("Access denied. Check the assigned driver token.");
      }
      return response;
    } finally {
      clearTimeout(timeout);
    }
  }
  async function refresh() {
    const role = await send("me");
    if (!role.ok) throw Error();
    if ((await role.json()).role !== "driver") {
      setData(undefined);
      queue.invalidate();
      throw Error("Driver access required.");
    }
    const fresh = await send("district");
    if (!fresh.ok) throw Error();
    setData(queue.accept(await fresh.json()));
    connect(true);
  }
  async function task(run: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    say("");
    try {
      await run();
    } catch (e) {
      connect(false);
      say(
        e instanceof Error &&
          /^(Older server revision|Access denied|Driver access|Choose |Upload |Action |Use )/.test(
            e.message,
          )
          ? e.message
          : "Connection unavailable. Review cached assignments and retry sync.",
      );
    } finally {
      running.current = false;
      setBusy(false);
      setItems(queue.pending());
    }
  }
  function reset() {
    if (running.current) return;
    Alert.alert(
      "Reset cached assignments?",
      "Only reset after the coordinator confirms a server restore. Offline assignments will be removed. All saved drafts stay on this device for review and will not upload automatically.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset cache",
          style: "destructive",
          onPress: () =>
            task(async () => {
              queue.resetAfterRestore();
              setData(undefined);
              setKits({});
              connect(false);
              say(
                "Cache reset. Sync to load assignments and review saved drafts.",
              );
            }),
        },
      ],
    );
  }
  function sync() {
    return task(async () => {
      await refresh();
      const { sent, rejected } = await queue.flush((draft) =>
        retryGateway(async () => (await send("actions", draft)).status),
      );
      await refresh();
      const needsReview = queue.pending().length;
      const summary =
        sent || rejected ? `${sent} sent · ${rejected} rejected. ` : "";
      say(
        summary +
          (needsReview
            ? `${needsReview} drafts need review before uploading.`
            : "Assignments up to date."),
      );
    });
  }
  useEffect(() => {
    void sync();
  }, []);
  function move(id: string, next?: string) {
    return task(async () => {
      if (!online || !data) return;
      const response = await send("actions", {
        action: next ? "position" : "depart",
        request_id: id,
        location: next,
        key: key(),
        version: data.version,
      });
      if (!response.ok)
        throw Error("Action not confirmed. Sync before moving.");
      setData(queue.accept(await response.json()));
    });
  }
  async function photo(id: string) {
    const picked = await Picker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.7,
      exif: false,
    });
    if (picked.canceled) return;
    const image = picked.assets[0];
    if (
      image.mimeType !== "image/jpeg" ||
      image.width * image.height > 4000000 ||
      (image.fileSize ?? 0) > 2097152
    )
      throw Error("Choose a fictional JPEG under 2 MiB and 4 megapixels.");
    const blob = await (await fetch(image.uri)).blob();
    if (blob.size > 2097152) throw Error("Choose a smaller JPEG.");
    if (
      !(
        await send(
          "photos/" + encodeURIComponent(id) + "/" + key(),
          undefined,
          blob,
        )
      ).ok
    )
      throw Error("Upload rejected.");
    say("Private exercise photo sent.");
  }
  function report() {
    if (!data || !data.edges.some((e) => e.id === edge.trim()))
      return say("Enter a listed segment identifier.");
    queue.enqueue({
      action: "report",
      key: key(),
      version: data.version,
      reason: reason.trim(),
      edge_id: edge.trim(),
      warning: true,
      captured_at: data.clock,
      coordinate: gps ? { lon: 76.41, lat: 9.43 } : undefined,
    });
    setReason("");
    setGps(false);
    setItems(queue.pending());
    say("Report queued. Sync to send.");
  }
  return (
    <>
      <View style={s.row}>
        <Button onPress={sync} disabled={busy} title="Sync now" />
        <Button
          title="Sign out"
          disabled={busy}
          onPress={() => {
            if (!running.current) {
              running.current = true;
              logout();
            }
          }}
        />
      </View>
      {data && (
        <Button
          title="Reset assignment cache"
          disabled={busy}
          onPress={reset}
        />
      )}
      {busy && <ActivityIndicator />}
      <Text accessibilityLiveRegion="polite">{message}</Text>
      {data && (
        <>
          <Text style={s.badge}>
            {online ? "Last sync" : "Cached only"} · v{data.version} ·{" "}
            {data.clock}
          </Text>
          {data.requests.length === 0 && <Text>No assigned trips.</Text>}
          {data.requests.map((r) => {
            const trip = data.deliveries[r.id];
            const next = data.edges.find(
              (e) => e.id === trip.remaining[0],
            )?.target;
            const count = Number(kits[r.id] ?? r.kits);
            return (
              <View style={s.card} key={r.id}>
                <Text style={s.heading}>
                  {r.destination} · {r.kits} kits
                </Text>
                <Text>
                  {r.id} · {trip.truck_id} · {trip.state}
                </Text>
                <Text>
                  Position: {trip.location} · {trip.remaining.join(" → ")}
                </Text>
                {trip.state === "held" && (
                  <Text>Hold for coordinator review.</Text>
                )}
                {trip.state === "approved" && (
                  <Button
                    title="Confirm departure online"
                    disabled={busy || !online || items.length > 0}
                    onPress={() => move(r.id)}
                  />
                )}
                {trip.state === "dispatched" && next && (
                  <Button
                    title={"Confirm position at " + next}
                    disabled={busy || !online || items.length > 0}
                    onPress={() => move(r.id, next)}
                  />
                )}
                {trip.state === "dispatched" &&
                  trip.location === r.destination &&
                  !next && (
                    <>
                      <TextInput
                        style={s.input}
                        accessibilityLabel="Kits received"
                        keyboardType="number-pad"
                        value={kits[r.id] ?? String(r.kits)}
                        onChangeText={(v) => setKits({ ...kits, [r.id]: v })}
                      />
                      <Button
                        title="Queue receipt"
                        disabled={
                          busy ||
                          !Number.isInteger(count) ||
                          count < 1 ||
                          count > r.kits ||
                          items.some(
                            (i) =>
                              i.draft.action === "receipt" &&
                              i.draft.request_id === r.id,
                          )
                        }
                        onPress={() => {
                          const added = queue.enqueue({
                            action: "receipt",
                            key: key(),
                            version: data.version,
                            request_id: r.id,
                            kits: count,
                          });
                          setItems(queue.pending());
                          say(
                            added
                              ? "Receipt queued. Sync to send."
                              : "Review the existing receipt in the outbox.",
                          );
                        }}
                      />
                    </>
                  )}
                <Button
                  title="Upload fictional JPEG privately"
                  disabled={!online || busy}
                  onPress={() => task(() => photo(r.id))}
                />
              </View>
            );
          })}
          <View style={s.card}>
            <Text style={s.heading}>Road warning</Text>
            <Text>
              Manual segments: {data.edges.map((e) => e.id).join(", ")}
            </Text>
            <TextInput
              style={s.input}
              accessibilityLabel="Segment"
              autoCapitalize="none"
              placeholder="Segment"
              value={edge}
              onChangeText={setEdge}
            />
            <TextInput
              style={s.input}
              accessibilityLabel="Incident"
              placeholder="Fictional incident"
              maxLength={160}
              value={reason}
              onChangeText={setReason}
            />
            <Text>
              Optional GPS consent drill. Only the simulated East ramp
              coordinates are shared.
            </Text>
            <Button
              title={gps ? "Remove exercise location" : "Check GPS consent"}
              disabled={busy}
              onPress={async () => {
                if (gps) {
                  setGps(false);
                  return;
                }
                const ok = await locationAllowed(
                  Location.requestForegroundPermissionsAsync,
                );
                setGps(ok);
                say(
                  ok
                    ? "Exercise location selected."
                    : "GPS unavailable. Use the manual segment.",
                );
              }}
            />
            <Button
              title="Queue warning"
              disabled={busy || !reason.trim() || !edge.trim()}
              onPress={report}
            />
          </View>
          <Text style={s.heading}>Outbox · {items.length}</Text>
          {items.map((entry: Entry) => {
            const { draft, status, cause } = entry;
            return (
              <View style={s.card} key={draft.key}>
                <Text>
                  {status} · {draft.action} · v{draft.version}
                </Text>
                <Text>
                  {draft.action === "receipt"
                    ? draft.request_id + " · " + draft.kits + " kits"
                    : draft.edge_id + " · " + draft.reason}
                </Text>
                {status === "conflict" && (
                  <>
                    <Text>
                      {cause === "changed"
                        ? "Server conflict. Check the draft against the latest assignment."
                        : cause === "invalid"
                          ? "Invalid submission. Correct the details in a new draft."
                          : cause === "restore"
                            ? "Saved before the restore. Confirm with the coordinator before entering a new draft."
                            : "Review the latest assignment before creating another draft."}
                    </Text>
                    {canRequeue(entry, data) && (
                      <Button
                        disabled={busy || !online}
                        title="Review and requeue"
                        onPress={() =>
                          Alert.alert(
                            "Requeue at revision " + data.version + "?",
                            draft.action === "receipt"
                              ? `Confirm ${draft.kits} kits for ${draft.request_id} at ${data.deliveries[draft.request_id].location}. Sync to submit.`
                              : `Confirm ${draft.edge_id} at ${draft.captured_at}. ${draft.reason}. Sync to submit.`,
                            [
                              { text: "Cancel", style: "cancel" },
                              {
                                text: "Requeue",
                                onPress: () =>
                                  task(async () => {
                                    queue.requeue(
                                      draft.key,
                                      data.version,
                                      key(),
                                    );
                                    say("Draft requeued. Sync to send.");
                                  }),
                              },
                            ],
                          )
                        }
                      />
                    )}
                    <Button
                      disabled={busy || !online}
                      title="Discard draft after review"
                      onPress={() => {
                        queue.discard(draft.key);
                        setItems(queue.pending());
                      }}
                    />
                  </>
                )}
              </View>
            );
          })}
        </>
      )}
    </>
  );
}
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#eff6f6" },
  body: { padding: 22, paddingTop: 50, gap: 14 },
  title: { fontSize: 29, fontWeight: "700", color: "#133745" },
  heading: { fontSize: 18, fontWeight: "600", color: "#133745" },
  row: { flexDirection: "row", justifyContent: "space-between" },
  card: { backgroundColor: "white", borderRadius: 14, padding: 16, gap: 12 },
  input: {
    borderWidth: 1,
    borderColor: "#8da8a8",
    padding: 12,
    borderRadius: 8,
  },
  badge: { color: "#0b655f", fontWeight: "700" },
});
