import { useEffect, useRef, useState } from "react";
import {
  SafeAreaView,
  ScrollView,
  View,
  Text,
  TextInput,
  Pressable,
  StatusBar,
  Platform,
  Keyboard,
  Alert,
} from "react-native";
import { openDatabaseSync } from "expo-sqlite";
import * as Crypto from "expo-crypto";
import * as Picker from "expo-image-picker";
import { outbox, type Draft } from "./queue";
import { exerciseTime, nextAction } from "./trip";
import { Assignment, Receipt } from "./TripScreens";
import { Report } from "./Report";
import { Outbox } from "./Outbox";
import { Action, s } from "./ui";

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
    <SafeAreaView
      style={[
        s.page,
        { paddingTop: Platform.OS === "android" ? StatusBar.currentHeight : 0 },
      ]}
    >
      <StatusBar barStyle="dark-content" />
      {session ? (
        <Field {...session} logout={() => signIn(undefined)} />
      ) : (
        <ScrollView
          contentContainerStyle={s.body}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={s.badge}>FloodWay · Training exercise</Text>
          <Text style={s.title} accessibilityRole="header">
            Field assignments
          </Text>
          <Text style={s.copy}>
            Sign in with your driver token to view your assigned truck. Use only
            fictional reports and photos in this drill.
          </Text>
          <Text style={s.subhead}>Driver token</Text>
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
          <Action
            title="Open assignments"
            disabled={!token.trim()}
            onPress={login}
          />
          {!!error && (
            <Text style={s.danger} accessibilityRole="alert">
              {error}
            </Text>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
type Screen = "Trips" | "Report" | "Outbox" | "Receipt";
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
  const [busy, setBusy] = useState(false);
  const [message, say] = useState("");
  const [online, connect] = useState(false);

  const [screen, setScreen] = useState<Screen>(
    items.length ? "Outbox" : "Trips",
  );
  const [receiptId, selectReceipt] = useState("");
  const [sending, setSending] = useState<string>();
  const [accepted, setAccepted] = useState<Draft[]>([]);
  const working = useRef(false);
  function show(tab: Screen) {
    Keyboard.dismiss();
    setScreen(tab);
  }
  function enqueue(draft: Draft) {
    if (working.current) return;
    try {
      queue.enqueue(draft);
      setItems(queue.pending());
      show("Outbox");
      say(
        draft.action === "receipt"
          ? "Receipt queued. Sync to send."
          : "Report queued. Sync to send.",
      );
    } catch {
      say("Could not save this draft. Check your outbox and device storage.");
    }
  }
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
    if (working.current) return;
    working.current = true;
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
      setItems(queue.pending());
      setSending(undefined);
      working.current = false;
      setBusy(false);
    }
  }
  function reset() {
    if (working.current) return;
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
              selectReceipt("");
              setAccepted([]);
              show("Trips");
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
      const confirmed = await queue.flush(async (draft) => {
        setSending(draft.key);
        const response = await send("actions", draft);
        // Save the accepted state before removing the durable retry key.
        if (response.status === 200)
          setData(queue.accept(await response.json()));
        return response.status;
      });
      setSending(undefined);
      setItems(queue.pending());
      if (queue.pending().length || confirmed.length) await refresh();
      if (confirmed.length) setAccepted(confirmed);
      say(
        queue.pending().length
          ? "Review conflicts before creating new drafts."
          : "Assignments up to date.",
      );
    });
  }
  useEffect(() => {
    void sync();
  }, []);
  function move(id: string, next?: string) {
    return task(async () => {
      if (!online || !data || queue.pending().length) return;
      const response = await send("actions", {
        action: next ? "position" : "depart",
        request_id: id,
        location: next,
        key: key(),
        version: data.version,
      });
      if (response.status === 409) {
        await refresh();
        say("Action declined. Review the latest assignment.");
        return;
      }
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
  const selected = data?.requests.find((r) => r.id === receiptId);
  const next = selected && data ? nextAction(data, selected, items) : undefined;
  const tabs: Screen[] = ["Trips", "Report", "Outbox"];
  const editing = !!data && (screen === "Report" || screen === "Receipt");
  return (
    <>
      <View style={[s.top, s.row]}>
        <Text style={s.brand}>FloodWay</Text>
        <Text style={[s.badge, { alignSelf: "center" }]}>Exercise</Text>
        <Action
          variant="header"
          title="Sign out"
          disabled={busy}
          onPress={() => {
            if (!working.current) {
              working.current = true;
              logout();
            }
          }}
        />
      </View>
      <View style={s.syncRow}>
        <View style={s.grow}>
          <Text style={[s.meta, online ? s.linkText : s.amber]}>
            {busy ? "Updating…" : online ? "Last sync" : "Cached only"}
            {data ? " · v" + data.version : ""}
          </Text>
          {data && (
            <Text style={s.meta}>Drill · {exerciseTime(data.clock)}</Text>
          )}
        </View>
        {!editing && (
          <Action
            title="Sync now"
            variant="secondary"
            disabled={busy}
            onPress={sync}
          />
        )}
      </View>
      {data && (
        <View style={s.tabBar}>
          {tabs.map((tab) => {
            const active =
              tab === screen || (tab === "Trips" && screen === "Receipt");
            const label = tab === "Outbox" ? "Outbox · " + items.length : tab;
            return (
              <Pressable
                key={tab}
                accessibilityRole="tab"
                accessibilityLabel={label}
                accessibilityState={{ selected: active, disabled: busy }}
                disabled={busy}
                onPress={() => show(tab)}
                style={[s.tab, active && s.current]}
              >
                <Text style={[s.tabText, active && s.linkText]}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      <ScrollView
        key={screen}
        contentContainerStyle={s.body}
        keyboardShouldPersistTaps="handled"
      >
        {!!message && (
          <Text
            accessibilityLiveRegion="polite"
            style={[s.meta, online ? s.linkText : s.amber]}
          >
            {message}
          </Text>
        )}
        {!data && !busy && (
          <Text style={s.copy}>
            Connect to load an authorized assignment or sign out and check your
            token.
          </Text>
        )}
        {data && (
          <>
            {screen === "Trips" && (
              <>
                {!data.requests.length && (
                  <Text style={s.copy}>No assigned trips.</Text>
                )}
                {data.requests.map((order) => (
                  <Assignment
                    key={order.id}
                    data={data}
                    order={order}
                    drafts={items}
                    online={online}
                    busy={busy}
                    move={move}
                    photo={(id) => task(() => photo(id))}
                    onReceipt={(id) => {
                      selectReceipt(id);
                      show("Receipt");
                    }}
                    openOutbox={() => show("Outbox")}
                  />
                ))}
              </>
            )}
            {screen === "Receipt" && selected && next?.action === "receipt" && (
              <Receipt
                data={data}
                order={selected}
                limit={next.limit}
                followUp={next.followUp}
                busy={busy}
                back={() => show("Trips")}
                submit={(kits) =>
                  enqueue({
                    action: "receipt",
                    request_id: selected.id,
                    kits,
                    key: key(),
                    version: data.version,
                  })
                }
              />
            )}
            {screen === "Report" && (
              <Report
                data={data}
                busy={busy}
                submit={(edge_id, reason, gps) =>
                  enqueue({
                    action: "report",
                    edge_id,
                    reason,
                    warning: true,
                    captured_at: data.clock,
                    version: data.version,
                    key: key(),
                    coordinate: gps ? { lon: 76.41, lat: 9.43 } : undefined,
                  })
                }
              />
            )}
            {screen === "Outbox" && (
              <Outbox
                data={data}
                items={items}
                busy={busy}
                accepted={accepted}
                online={online}
                sending={sending}
                discard={(id) => {
                  queue.discard(id);
                  setItems(queue.pending());
                  say("Rejected draft discarded.");
                }}
              />
            )}
            {!editing && (
              <Action
                title="Reset assignment cache"
                variant="secondary"
                disabled={busy}
                onPress={reset}
              />
            )}
            {data.syncedAt && (
              <Text style={s.meta}>
                Last server update · {new Date(data.syncedAt).toLocaleString()}{" "}
                (device time)
              </Text>
            )}
          </>
        )}
      </ScrollView>
    </>
  );
}
