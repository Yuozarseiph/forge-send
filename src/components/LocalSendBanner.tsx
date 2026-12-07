import {
  Download,
  ExternalLink,
  Globe,
  Laptop,
  Monitor,
  Smartphone,
  Terminal,
} from "lucide-react";
import { type LocaleCode, translations } from "../i18n";

export function LocalSendBanner({ locale }: { locale: LocaleCode }) {
  const b = translations[locale].localsendBox;

  const platforms = [
    {
      label: b.windows,
      href: "https://localsend.org/download?os=windows",
      Icon: Monitor,
    },
    {
      label: b.android,
      href: "https://localsend.org/download?os=android",
      Icon: Smartphone,
    },
    {
      label: b.ios,
      href: "https://localsend.org/download?os=ios",
      Icon: Smartphone,
    },
    {
      label: b.macos,
      href: "https://localsend.org/download?os=macos",
      Icon: Laptop,
    },
    {
      label: b.linux,
      href: "https://localsend.org/download?os=linux",
      Icon: Terminal,
    },
    {
      label: b.webApp,
      href: "https://web.localsend.org",
      Icon: Globe,
    },
  ];

  return (
    <section className="rounded-xl border border-[var(--app-border)] bg-[var(--app-card)] p-5 flex flex-col gap-4">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <span className="w-fit text-[11px] font-bold px-2.5 py-0.5 rounded-md border border-[var(--app-border)] bg-[var(--app-secondary-bg)] text-[var(--app-accent)]">
            {b.badge}
          </span>
          <h3 className="text-base font-bold text-[var(--app-text)]">
            {b.title}
          </h3>
          <p className="text-xs sm:text-sm text-[var(--app-text-muted)] leading-7 max-w-3xl">
            {b.desc}
          </p>
        </div>

        <a
          href="https://localsend.org/download"
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 h-10 px-4 rounded-lg bg-[var(--app-primary-bg)] hover:bg-[var(--app-primary-hover)] text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
        >
          <Download className="size-4 shrink-0" strokeWidth={1.75} />
          <span>{b.officialDownloads}</span>
          <ExternalLink className="size-3.5 shrink-0 opacity-85" strokeWidth={1.75} />
        </a>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
        {platforms.map(({ label, href, Icon }) => (
          <a
            key={label}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="h-10 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] hover:bg-[var(--app-secondary-bg)] hover:border-[var(--app-accent)] text-xs font-semibold text-[var(--app-text)] flex items-center justify-center gap-2 transition-colors"
          >
            <Icon className="size-4 text-[var(--app-accent)] shrink-0" strokeWidth={1.75} />
            <span className="truncate">{label}</span>
          </a>
        ))}
      </div>
    </section>
  );
}
