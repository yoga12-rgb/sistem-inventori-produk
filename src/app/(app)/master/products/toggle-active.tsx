"use client";

import { useActionState, useEffect, useRef } from "react";
import { Power } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import {
  toggleProductActiveAction,
  type ProductFormState,
} from "./actions";

const initialState: ProductFormState = { ok: false };

export function ToggleActiveButton({
  id,
  active,
}: {
  id: string;
  active: boolean;
}) {
  const toast = useToast();
  const [state, action, pending] = useActionState(
    toggleProductActiveAction,
    initialState,
  );
  const prevStateRef = useRef(state);

  useEffect(() => {
    if (prevStateRef.current === state) return;
    prevStateRef.current = state;
    if (!state.ok && state.message) {
      toast.error("Gagal mengubah status produk", state.message);
    }
  }, [state, toast]);

  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="next" value={active ? "false" : "true"} />
      <Button
        type="submit"
        size="sm"
        variant={active ? "ghost" : "secondary"}
        disabled={pending}
      >
        <Power className="h-4 w-4" />
        {active ? "Nonaktifkan" : "Aktifkan"}
      </Button>
    </form>
  );
}
