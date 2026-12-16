// SHA-256 fallback for trusted LAN HTTP, where WebCrypto is unavailable.
// Constants are the fractional cube roots of the first 64 primes (FIPS 180-4).
export async function manualDigest(bytes) {
  if (globalThis.crypto?.subtle) return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
  const primes = []; for (let n = 2; primes.length < 64; n++) if (primes.every(p => p * p > n || n % p !== 0)) primes.push(n);
  const constants = primes.map(p => (Math.cbrt(p) % 1 * 4294967296) | 0);
  const state = primes.slice(0, 8).map(p => (Math.sqrt(p) % 1 * 4294967296) | 0);
  const data = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64); data.set(bytes); data[bytes.length] = 128;
  const view = new DataView(data.buffer); view.setUint32(data.length - 8, Math.floor(bytes.length / 536870912)); view.setUint32(data.length - 4, bytes.length * 8);
  const rotate = (v, n) => (v >>> n) | (v << (32 - n));
  const words = new Int32Array(64);
  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getInt32(offset + i * 4);
    for (let i = 16; i < 64; i++) { const x = words[i - 15], y = words[i - 2]; words[i] = words[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + words[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10)); }
    let [a,b,c,d,e,f,g,h] = state;
    for (let i = 0; i < 64; i++) { const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + constants[i] + words[i]) | 0, t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0; h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0; }
    [a,b,c,d,e,f,g,h].forEach((v, i) => state[i] = (state[i] + v) | 0);
  }
  return state.map(v => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
