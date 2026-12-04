import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ALL_MODELS, modelOptions } from "./model-filter";
import type { OverviewModel } from "./api";
import { Icon } from "./ui";

type Props = {
  models: OverviewModel[] | undefined;
  value: string;
  onChange: (model: string) => void;
  disabled?: boolean;
  id: string;
};

/**
 * Per-panel model scope. Independent selects can show different models at once.
 */
export function ModelFilterSelect({
  models,
  value,
  onChange,
  disabled,
  id,
}: Props) {
  const options = modelOptions(models);
  const filtered = value !== ALL_MODELS;
  return (
    <div className={`model-filter-wrap${filtered ? " is-filtered" : ""}`}>
      <label className={`model-filter${filtered ? " is-filtered" : ""}`} htmlFor={id}>
        <span className="visually-hidden">模型选择</span>
        <NativeSelect
          id={id}
          data-testid={id}
          value={value}
          disabled={disabled || options.length === 0}
          aria-label="模型选择"
          onChange={(event) => onChange(event.target.value)}
        >
          <NativeSelectOption value={ALL_MODELS}>
            {options.length > 0 ? `全部模型 (${options.length})` : "全部模型"}
          </NativeSelectOption>
          {options.map((model) => (
            <NativeSelectOption key={model} value={model}>
              {model}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      {filtered && !disabled && (
        <button
          type="button"
          className="model-filter-clear"
          aria-label="清除模型筛选"
          title="恢复全部模型"
          onClick={() => onChange(ALL_MODELS)}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
