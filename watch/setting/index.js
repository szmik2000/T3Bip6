// Settings page shown in the Zepp phone app (your watch → App settings → T3 Chat).
AppSettingsPage({
  build(props) {
    const store = props.settingsStorage;
    const val = (k) => store.getItem(k) || "";
    const field = (label, key, placeholder) =>
      TextInput({
        label,
        placeholder,
        value: val(key),
        labelStyle: { fontSize: "14px", color: "#666" },
        subStyle: { fontSize: "16px", color: "#111", wordBreak: "break-all" },
        onChange: (value) => store.setItem(key, String(value || "").trim()),
      });
    const note = (text, extra) =>
      Text({ paragraph: true, style: Object.assign({ fontSize: "13px", color: "#666", marginTop: "8px" }, extra || {}) }, text);

    const status = val("pairStatus");
    const paired = Boolean(val("apiKey"));
    const away = Boolean(val("t3Url") && val("t3Token"));

    return View({ style: { padding: "16px 20px" } }, [
      Text({ bold: true, paragraph: true, style: { fontSize: "20px", marginBottom: "6px" } }, "T3 Chat"),
      note(
        paired
          ? `Paired ✓${away ? " · text works anywhere via T3 Connect" : ""}`
          : "Not paired yet. On your PC open http://127.0.0.1:8787/pair (bridge running), then fill in both fields below.",
        { color: paired ? "#1a7f37" : "#9a6700", fontSize: "14px" },
      ),
      status ? note(status) : null,
      field("Bridge URL", "bridgeUrl", "http://192.168.0.27:8787"),
      field("Pairing code (6 digits)", "pairCode", "123456"),
      note("The phone pairs as soon as you enter the code (or the next time the watch app opens)."),
      field("Quick replies (separate with |)", "quickReplies", "Continue | Yes, go ahead | Stop and wait for me"),
      Text({ bold: true, paragraph: true, style: { fontSize: "15px", marginTop: "18px" } }, "Advanced"),
      field("API key (filled in by pairing)", "apiKey", ""),
      note("Media and Remote T3 need the PC bridge: same Wi-Fi, or Tailscale (use the PC's 100.x address as the Bridge URL)."),
    ].filter(Boolean));
  },
});
