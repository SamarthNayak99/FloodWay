// Keep the previous console isolated as a fallback, including its global CSS.
if (new URLSearchParams(location.search).get("classic") === "1") {
  void import("./Classic");
} else {
  void import("./workspace/App");
}
