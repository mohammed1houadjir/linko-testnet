// سكربت تحقق عميل linko: يجلب manifest ويتحقق من بصمة كل أصل قبل استخدامه
// الاستخدام: linkoVerify.fetchAsset("https://linko-testnet.vercel.app", "mysite", "index.html")
(function () {
  async function sha256Hex(buffer) {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  async function fetchAsset(base, slug, path) {
    const manifestResponse = await fetch(`${base}/api/cdn/${slug}/manifest.json`);
    if (!manifestResponse.ok) throw new Error("manifest fetch failed");
    const { manifest } = await manifestResponse.json();
    const entry = manifest.files.find((file) => file.path === path);
    if (!entry) throw new Error("path not in manifest");
    const assetResponse = await fetch(`${base}/api/cdn/${slug}/${path}`);
    if (!assetResponse.ok) throw new Error("asset fetch failed");
    const data = await assetResponse.arrayBuffer();
    const cid = await sha256Hex(data);
    if (cid !== entry.cid) throw new Error("cid mismatch: refusing unverified asset");
    return { data, cid, contentType: entry.contentType };
  }
  window.linkoVerify = { fetchAsset, sha256Hex };
})();
