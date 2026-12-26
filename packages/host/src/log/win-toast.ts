const APP_IDS = {
  stable: "Microsoft.VisualStudioCode",
  insiders: "Microsoft.VisualStudioCodeInsiders",
  oss: "Microsoft.CodeOSS",
  vscodium: "VSCodium.VSCodium",
  vscodiumInsiders: "VSCodium.VSCodiumInsiders",
} as const;
export function resolveHostAppId(appName?: string, uriScheme?: string): string {
  const name = (appName ?? "").toLowerCase();
  const scheme = (uriScheme ?? "").toLowerCase();
  if (scheme === "vscode-insiders" || name === "visual studio code - insiders") return APP_IDS.insiders;
  if (scheme === "vscodium-insiders" || name === "vscodium - insiders") return APP_IDS.vscodiumInsiders;
  if (scheme === "vscodium" || name === "vscodium") return APP_IDS.vscodium;
  if (scheme === "code-oss" || name === "code - oss") return APP_IDS.oss;
  return APP_IDS.stable;
}
export function escapePsXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function psQuote(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}
export function buildWinToast(title: string, body: string, logoPath: string | undefined, appId: string, launch?: string): string {
  const ps = [
    "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]|Out-Null",
    `[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]|Out-Null`,
    `$xml = New-Object Windows.Data.Xml.Dom.XmlDocument`,
    `$xml.LoadXml('<toast${launch ? ` activationType="protocol" launch="${escapePsXml(launch)}"` : ""}><visual><binding template="ToastGeneric">${logoPath ? `<image placement="appLogoOverride" src="${escapePsXml(logoPath)}" />` : ""}<text>${escapePsXml(title)}</text><text>${escapePsXml(body)}</text></binding></visual></toast>')`,
    `$n=[Windows.UI.Notifications.ToastNotification]::new($xml)`,
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${psQuote(appId)}).Show($n)`,
  ].join("\n");
  return ps;
}