import { Pressable, StyleSheet, Text, View } from "react-native";

export const colors = {
  ink: "#102C35",
  muted: "#506670",
  canvas: "#F3F6F5",
  paper: "#FFFFFF",
  primary: "#006858",
  mint: "#DDF4EA",
  border: "#CBD9D6",
  amber: "#8A4A00",
  sand: "#FFF0D6",
  red: "#AC2D40",
  rose: "#FDE8EA",
};

export function Action({
  title,
  onPress,
  disabled = false,
  variant = "primary",
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "primary" | "secondary" | "danger" | "header";
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        s.button,
        variant !== "primary" && s.secondary,
        variant === "header" && s.headerButton,
        pressed && s.pressed,
        disabled && variant !== "header" && s.disabled,
      ]}
    >
      <Text
        style={[
          s.buttonText,
          variant === "secondary" && s.linkText,
          variant === "danger" && s.danger,
          variant === "header" && s.headerText,
          disabled && variant !== "header" && s.muted,
        ]}
      >
        {title}
      </Text>
    </Pressable>
  );
}

export function Notice({
  title,
  detail,
  alert = false,
}: {
  title: string;
  detail: string;
  alert?: boolean;
}) {
  return (
    <View style={[s.notice, alert && s.caution]}>
      <Text style={[s.subhead, alert ? s.amber : s.linkText]}>{title}</Text>
      <Text style={[s.copy, alert ? s.amber : s.linkText]}>{detail}</Text>
    </View>
  );
}

const c = colors;
export const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.canvas },
  top: { backgroundColor: c.ink, paddingHorizontal: 18, paddingVertical: 7 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  brand: {
    color: c.paper,
    fontSize: 23,
    fontWeight: "700",
    letterSpacing: -0.8,
  },
  badge: {
    alignSelf: "flex-start",
    backgroundColor: c.mint,
    color: c.primary,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "700",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  button: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 52,
    borderRadius: 8,
    backgroundColor: c.primary,
  },
  secondary: {
    minHeight: 46,
    backgroundColor: c.paper,
    borderWidth: 1,
    borderColor: "#829994",
  },
  headerButton: {
    minHeight: 44,
    backgroundColor: c.ink,
    borderWidth: 0,
    paddingHorizontal: 4,
  },
  buttonText: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: "700",
    textAlign: "center",
    color: c.paper,
  },
  headerText: { fontSize: 15, color: "#C4F8E5" },
  pressed: { opacity: 0.76 },
  disabled: { backgroundColor: "#E3EBE8" },
  body: {
    gap: 16,
    padding: 20,
    paddingBottom: 56,
    width: "100%",
    maxWidth: 620,
    alignSelf: "center",
  },
  group: { gap: 12 },
  compact: { gap: 5 },
  card: {
    gap: 12,
    backgroundColor: c.paper,
    padding: 16,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: c.border,
  },
  notice: { gap: 6, padding: 14, borderRadius: 8, backgroundColor: c.mint },
  caution: { backgroundColor: c.sand },
  amber: { color: c.amber },
  eyebrow: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    color: c.primary,
    textTransform: "uppercase",
    letterSpacing: 0.9,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.7,
    fontWeight: "700",
    color: c.ink,
  },
  subhead: { fontSize: 18, lineHeight: 24, fontWeight: "700", color: c.ink },
  copy: { fontSize: 16, lineHeight: 24, color: c.ink },
  meta: {
    fontSize: 14,
    lineHeight: 20,
    color: c.muted,
    fontVariant: ["tabular-nums"],
  },
  linkText: { color: c.primary, fontWeight: "600" },
  muted: { color: c.muted },
  danger: { color: c.red },
  input: {
    fontSize: 16,
    lineHeight: 24,
    color: c.ink,
    backgroundColor: c.paper,
    borderWidth: 1,
    borderColor: "#738D88",
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 52,
  },
  tabBar: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderColor: c.border,
    backgroundColor: c.paper,
  },
  tab: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 4,
    paddingVertical: 9,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 3,
    borderColor: "transparent",
  },
  current: { borderColor: c.primary },
  tabText: {
    fontSize: 15,
    fontWeight: "600",
    textAlign: "center",
    color: c.muted,
  },
  syncRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: c.paper,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  grow: { flex: 1 },
  selected: { backgroundColor: c.mint, borderColor: c.primary },
});
