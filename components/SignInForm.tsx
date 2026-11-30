"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signInRefusalMessage } from "@/lib/access/sign-in-message";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { Field, INPUT_CLASS } from "@/components/ui/Field";

/** Email and password sign-in; on success, the console's overview. */
export function SignInForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        setError(signInRefusalMessage(response.status, await response.json().catch(() => null)));
        return;
      }
      router.push("/console");
      router.refresh();
    } catch {
      setError("The server could not be reached. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
      {error && (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      )}
      <CredentialField id="email" label="Email" type="email" autoComplete="email" value={email} onChange={setEmail} />
      <CredentialField id="password" label="Password" type="password" autoComplete="current-password" value={password} onChange={setPassword} />
      <Button type="submit" variant="primary" disabled={pending} className="h-9 w-full">
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

function CredentialField({
  id,
  label,
  type,
  autoComplete,
  value,
  onChange,
}: {
  id: string;
  label: string;
  type: "email" | "password";
  autoComplete: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} htmlFor={id}>
      <input id={id} name={id} type={type} autoComplete={autoComplete} required value={value} onChange={(e) => onChange(e.target.value)} className={INPUT_CLASS} />
    </Field>
  );
}
