"use client";

import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { toggleCategoryActiveAction } from "./actions";

export function ToggleActiveButton({
  id,
  active,
}: {
  id: string;
  active: boolean;
}) {
  const toast = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await toggleCategoryActiveAction(id, !active);
          if (!res.ok) {
            toast.error(
              "Gagal mengubah status kategori",
              res.message ?? "Coba lagi.",
            );
          }
        })
      }
    >
      {pending ? "…" : active ? "Nonaktifkan" : "Aktifkan"}
    </Button>
  );
}
