import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Sistem Inventaris Multi-Outlet",
    short_name: "Inventaris",
    description:
      "Manajemen stok, produksi, penjualan, dan transfer real-time untuk multi-outlet.",
    start_url: "/",
    display: "standalone",
    background_color: "#0a0a0a",
    theme_color: "#9a3412",
    icons: [
      {
        src: "/icon-192.svg",
        sizes: "192x192",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/icon-512.svg",
        sizes: "512x512",
        type: "image/svg+xml",
        purpose: "maskable",
      },
    ],
  };
}
