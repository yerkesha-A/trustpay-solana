import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { short } from "./chain";

export default function ChainLink({ value, href }: { value: string; href: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <span className="chain-link">
      <a href={href} target="_blank" rel="noreferrer" title={value}>{short(value)}</a>
      <button type="button" className="copy-address" aria-label={`Скопировать ${value}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setFeedback("Скопировано");
          } catch {
            setFeedback("Копирование недоступно");
          }
        }}>
        {feedback === "Скопировано" ? <Check size={15} /> : <Copy size={15} />}
      </button>
      <span className="copy-feedback" role="status">{feedback}</span>
    </span>
  );
}
