const API_URL = process.env.API_URL ?? "http://localhost:4000";

// Check the backend on every request instead of at build time.
export const dynamic = "force-dynamic";

async function getServerStatus(): Promise<string> {
  try {
    const res = await fetch(`${API_URL}/api/health`);
    if (!res.ok) return `error (${res.status})`;
    const body: { status: string } = await res.json();
    return body.status;
  } catch {
    return "unreachable";
  }
}

export default async function Home() {
  const status = await getServerStatus();

  return (
    <main>
      <h1>Synthesis Data Generator</h1>
      <p>Server status: {status}</p>
    </main>
  );
}
