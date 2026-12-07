// Settings page shown in the Zepp phone app (Profile → your watch → App settings → T3 Chat).
AppSettingsPage({
  build(props) {
    const store = props.settingsStorage;
    const field = (label, key, placeholder) =>
      TextInput({
        label,
        placeholder,
        value: store.getItem(key) || "",
        labelStyle: { fontSize: "14px", color: "#666" },
        subStyle: { fontSize: "16px", color: "#111", wordBreak: "break-all" },
        onChange: (value) => store.setItem(key, String(value || "").trim()),
      });

    return View({ style: { padding: "16px 20px" } }, [
      Text({ bold: true, paragraph: true, style: { fontSize: "20px", marginBottom: "8px" } }, "T3 Chat"),
      Text(
        { paragraph: true, style: { fontSize: "14px", color: "#555", marginBottom: "12px" } },
        "Start the bridge on your PC (npm start in T3Bip6/bridge). It prints its address and API key.",
      ),
      field("Bridge URL", "bridgeUrl", "http://192.168.0.27:8787"),
      field("API key", "apiKey", "from bridge/.data/config.json"),
      field("Quick replies (separate with |)", "quickReplies", "Continue | Yes, go ahead | Stop and wait for me"),
      Text(
        { paragraph: true, style: { fontSize: "13px", color: "#777", marginTop: "12px" } },
        "Away from home: use your PC's Tailscale address (100.x.y.z:8787) with Tailscale on the phone, or an https tunnel URL.",
      ),
    ]);
  },
});
