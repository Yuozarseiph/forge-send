import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

type DropdownProps<Value extends string> = {
  label: string;
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
};

export function SettingsDropdown<Value extends string>({
  label,
  value,
  options,
  onChange,
}: DropdownProps<Value>) {
  const id = useId();
  const container = useRef<HTMLDivElement>(null);
  const control = useRef<HTMLButtonElement>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const open = activeIndex !== null;

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) {
        setActiveIndex(null);
      }
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [open]);

  function select(index: number) {
    onChange(options[index].value);
    setActiveIndex(null);
    control.current?.focus();
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex(open
          ? Math.min(options.length - 1, Math.max(0, activeIndex + step))
          : Math.max(0, selectedIndex));
        break;
      }
      case "Home":
      case "End":
        if (!open) return;
        setActiveIndex(event.key === "Home" ? 0 : options.length - 1);
        break;
      case "Enter":
      case " ":
        if (open) select(activeIndex);
        else setActiveIndex(Math.max(0, selectedIndex));
        break;
      case "Escape":
        if (!open) return;
        setActiveIndex(null);
        event.stopPropagation();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <div ref={container} className="settings-dropdown">
      <button
        ref={control}
        type="button"
        role="combobox"
        aria-label={label}
        aria-controls={id}
        aria-expanded={open}
        aria-activedescendant={open ? `${id}-${activeIndex}` : undefined}
        onBlur={() => setActiveIndex(null)}
        onClick={() => setActiveIndex(open ? null : Math.max(0, selectedIndex))}
        onKeyDown={handleKey}
      >
        <span>{options[selectedIndex]?.label ?? value}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      <ul id={id} role="listbox" aria-label={label} hidden={!open}>
        {options.map((option, index) => (
          <li
            key={option.value}
            id={`${id}-${index}`}
            role="option"
            aria-selected={value === option.value}
            data-active={index === activeIndex}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => select(index)}
          >
            {option.label}
            {value === option.value && <Check size={15} aria-hidden="true" />}
          </li>
        ))}
      </ul>
    </div>
  );
}
