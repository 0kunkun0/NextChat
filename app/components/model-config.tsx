import { ServiceProvider } from "@/app/constant";
import { ModalConfigValidator, ModelConfig } from "../store";

import Locale from "../locales";
import { InputRange } from "./input-range";
import { ListItem, Select } from "./ui-lib";
import { useAllModels } from "../utils/hooks";
import { groupBy } from "lodash-es";
import styles from "./model-config.module.scss";
import { getModelProvider } from "../utils/model";
import {
  buildLatestReminderContent,
  computeWeekday,
  LATEST_REMINDER_PLATFORM,
  normalizeLatestReminder,
  resolveReminderDate,
  type LatestReminderConfig,
} from "../utils/latest-reminder";

export function ModelConfigList(props: {
  modelConfig: ModelConfig;
  updateConfig: (updater: (config: ModelConfig) => void) => void;
}) {
  const allModels = useAllModels();
  const groupModels = groupBy(
    allModels.filter((v) => v.available),
    "provider.providerName",
  );
  const value = `${props.modelConfig.model}@${props.modelConfig?.providerName}`;
  const compressModelValue = `${props.modelConfig.compressModel}@${props.modelConfig?.compressProviderName}`;

  // 老配置 / 老面具可能没有 latestReminder 字段，这里统一补齐再展示
  const reminder = normalizeLatestReminder(props.modelConfig.latestReminder);
  const reminderDate = resolveReminderDate(reminder);
  const reminderWeekday = computeWeekday(
    reminderDate.year,
    reminderDate.month,
    reminderDate.day,
    reminder.language,
  );
  const reminderPreview = buildLatestReminderContent(reminder);

  const updateReminder = (patch: Partial<LatestReminderConfig>) => {
    props.updateConfig((config) => {
      config.latestReminder = {
        ...normalizeLatestReminder(config.latestReminder),
        ...patch,
      };
    });
  };

  return (
    <>
      <ListItem title={Locale.Settings.Model}>
        <Select
          aria-label={Locale.Settings.Model}
          value={value}
          align="left"
          onChange={(e) => {
            const [model, providerName] = getModelProvider(
              e.currentTarget.value,
            );
            props.updateConfig((config) => {
              config.model = ModalConfigValidator.model(model);
              config.providerName = providerName as ServiceProvider;
            });
          }}
        >
          {Object.keys(groupModels).map((providerName, index) => (
            <optgroup label={providerName} key={index}>
              {groupModels[providerName].map((v, i) => (
                <option value={`${v.name}@${v.provider?.providerName}`} key={i}>
                  {v.displayName}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </ListItem>
      <ListItem
        title={Locale.Settings.Temperature.Title}
        subTitle={Locale.Settings.Temperature.SubTitle}
      >
        <InputRange
          aria={Locale.Settings.Temperature.Title}
          value={props.modelConfig.temperature?.toFixed(1)}
          min="0"
          max="1" // lets limit it to 0-1
          step="0.1"
          onChange={(e) => {
            props.updateConfig(
              (config) =>
                (config.temperature = ModalConfigValidator.temperature(
                  e.currentTarget.valueAsNumber,
                )),
            );
          }}
        ></InputRange>
      </ListItem>
      <ListItem
        title={Locale.Settings.TopP.Title}
        subTitle={Locale.Settings.TopP.SubTitle}
      >
        <InputRange
          aria={Locale.Settings.TopP.Title}
          value={(props.modelConfig.top_p ?? 1).toFixed(1)}
          min="0"
          max="1"
          step="0.1"
          onChange={(e) => {
            props.updateConfig(
              (config) =>
                (config.top_p = ModalConfigValidator.top_p(
                  e.currentTarget.valueAsNumber,
                )),
            );
          }}
        ></InputRange>
      </ListItem>
      <ListItem
        title={Locale.Settings.MaxTokens.Title}
        subTitle={Locale.Settings.MaxTokens.SubTitle}
      >
        <input
          aria-label={Locale.Settings.MaxTokens.Title}
          type="number"
          min={1024}
          max={512000}
          value={props.modelConfig.max_tokens}
          onChange={(e) =>
            props.updateConfig(
              (config) =>
                (config.max_tokens = ModalConfigValidator.max_tokens(
                  e.currentTarget.valueAsNumber,
                )),
            )
          }
        ></input>
      </ListItem>

      {props.modelConfig?.providerName == ServiceProvider.Google ? null : (
        <>
          <ListItem
            title={Locale.Settings.PresencePenalty.Title}
            subTitle={Locale.Settings.PresencePenalty.SubTitle}
          >
            <InputRange
              aria={Locale.Settings.PresencePenalty.Title}
              value={props.modelConfig.presence_penalty?.toFixed(1)}
              min="-2"
              max="2"
              step="0.1"
              onChange={(e) => {
                props.updateConfig(
                  (config) =>
                    (config.presence_penalty =
                      ModalConfigValidator.presence_penalty(
                        e.currentTarget.valueAsNumber,
                      )),
                );
              }}
            ></InputRange>
          </ListItem>

          <ListItem
            title={Locale.Settings.FrequencyPenalty.Title}
            subTitle={Locale.Settings.FrequencyPenalty.SubTitle}
          >
            <InputRange
              aria={Locale.Settings.FrequencyPenalty.Title}
              value={props.modelConfig.frequency_penalty?.toFixed(1)}
              min="-2"
              max="2"
              step="0.1"
              onChange={(e) => {
                props.updateConfig(
                  (config) =>
                    (config.frequency_penalty =
                      ModalConfigValidator.frequency_penalty(
                        e.currentTarget.valueAsNumber,
                      )),
                );
              }}
            ></InputRange>
          </ListItem>

          <ListItem
            title={Locale.Settings.InjectSystemPrompts.Title}
            subTitle={Locale.Settings.InjectSystemPrompts.SubTitle}
          >
            <input
              aria-label={Locale.Settings.InjectSystemPrompts.Title}
              type="checkbox"
              checked={props.modelConfig.enableInjectSystemPrompts}
              onChange={(e) =>
                props.updateConfig(
                  (config) =>
                    (config.enableInjectSystemPrompts =
                      e.currentTarget.checked),
                )
              }
            ></input>
          </ListItem>

          <ListItem
            title={Locale.Settings.InputTemplate.Title}
            subTitle={Locale.Settings.InputTemplate.SubTitle}
          >
            <input
              aria-label={Locale.Settings.InputTemplate.Title}
              type="text"
              value={props.modelConfig.template}
              onChange={(e) =>
                props.updateConfig(
                  (config) => (config.template = e.currentTarget.value),
                )
              }
            ></input>
          </ListItem>
        </>
      )}
      <ListItem
        title={Locale.Settings.LatestReminder.Title}
        subTitle={Locale.Settings.LatestReminder.SubTitle}
      >
        <input
          aria-label={Locale.Settings.LatestReminder.Enable}
          type="checkbox"
          checked={reminder.enabled}
          onChange={(e) => updateReminder({ enabled: e.currentTarget.checked })}
        ></input>
      </ListItem>

      {reminder.enabled && (
        <>
          <ListItem
            title={Locale.Settings.LatestReminder.Date}
            subTitle={Locale.Settings.LatestReminder.DateSubTitle}
          >
            <div className={styles["latest-reminder-date"]}>
              {/* 0 = 用当天，输入框里显示为空；避免输 2026 变成 02026 */}
              <input
                aria-label="year"
                type="number"
                min={0}
                max={9999}
                value={reminder.year || ""}
                onChange={(e) => {
                  const n = e.currentTarget.valueAsNumber;
                  updateReminder({ year: Number.isFinite(n) ? n : 0 });
                }}
              ></input>
              <span>/</span>
              <input
                aria-label="month"
                type="number"
                min={0}
                max={12}
                value={reminder.month || ""}
                onChange={(e) => {
                  const n = e.currentTarget.valueAsNumber;
                  updateReminder({ month: Number.isFinite(n) ? n : 0 });
                }}
              ></input>
              <span>/</span>
              <input
                aria-label="day"
                type="number"
                min={0}
                max={31}
                value={reminder.day || ""}
                onChange={(e) => {
                  const n = e.currentTarget.valueAsNumber;
                  updateReminder({ day: Number.isFinite(n) ? n : 0 });
                }}
              ></input>
            </div>
          </ListItem>

          <ListItem title={Locale.Settings.LatestReminder.Weekday}>
            <span>{reminderWeekday}</span>
          </ListItem>

          <ListItem title={Locale.Settings.LatestReminder.Language}>
            <Select
              aria-label={Locale.Settings.LatestReminder.Language}
              value={reminder.language}
              onChange={(e) =>
                updateReminder({
                  language: e.currentTarget
                    .value as LatestReminderConfig["language"],
                })
              }
            >
              <option value="中文">中文</option>
              <option value="English">English</option>
            </Select>
          </ListItem>

          <ListItem
            title={Locale.Settings.LatestReminder.Location}
            subTitle={Locale.Settings.LatestReminder.LocationSubTitle}
          >
            <input
              aria-label={Locale.Settings.LatestReminder.Location}
              type="text"
              value={reminder.location}
              onChange={(e) =>
                updateReminder({ location: e.currentTarget.value })
              }
            ></input>
          </ListItem>

          <ListItem title={Locale.Settings.LatestReminder.Platform}>
            <span>{LATEST_REMINDER_PLATFORM}</span>
          </ListItem>

          <ListItem
            className={styles["latest-reminder-preview"]}
            title={Locale.Settings.LatestReminder.Preview}
          >
            <code>{reminderPreview ?? ""}</code>
          </ListItem>
        </>
      )}

      <ListItem
        title={Locale.Settings.HistoryCount.Title}
        subTitle={Locale.Settings.HistoryCount.SubTitle}
      >
        <InputRange
          aria={Locale.Settings.HistoryCount.Title}
          title={props.modelConfig.historyMessageCount.toString()}
          value={props.modelConfig.historyMessageCount}
          min="0"
          max="10000"
          step="1"
          onChange={(e) =>
            props.updateConfig(
              (config) => (config.historyMessageCount = e.target.valueAsNumber),
            )
          }
        ></InputRange>
      </ListItem>

      <ListItem
        title={Locale.Settings.CompressThreshold.Title}
        subTitle={Locale.Settings.CompressThreshold.SubTitle}
      >
        <input
          aria-label={Locale.Settings.CompressThreshold.Title}
          type="number"
          min={500}
          max={800000}
          value={props.modelConfig.compressMessageLengthThreshold}
          onChange={(e) =>
            props.updateConfig(
              (config) =>
                (config.compressMessageLengthThreshold =
                  e.currentTarget.valueAsNumber),
            )
          }
        ></input>
      </ListItem>
      <ListItem title={Locale.Memory.Title} subTitle={Locale.Memory.Send}>
        <input
          aria-label={Locale.Memory.Title}
          type="checkbox"
          checked={props.modelConfig.sendMemory}
          onChange={(e) =>
            props.updateConfig(
              (config) => (config.sendMemory = e.currentTarget.checked),
            )
          }
        ></input>
      </ListItem>
      <ListItem
        title={Locale.Settings.CompressModel.Title}
        subTitle={Locale.Settings.CompressModel.SubTitle}
      >
        <Select
          className={styles["select-compress-model"]}
          aria-label={Locale.Settings.CompressModel.Title}
          value={compressModelValue}
          onChange={(e) => {
            const [model, providerName] = getModelProvider(
              e.currentTarget.value,
            );
            props.updateConfig((config) => {
              config.compressModel = ModalConfigValidator.model(model);
              config.compressProviderName = providerName as ServiceProvider;
            });
          }}
        >
          {allModels
            .filter((v) => v.available)
            .map((v, i) => (
              <option value={`${v.name}@${v.provider?.providerName}`} key={i}>
                {v.displayName}({v.provider?.providerName})
              </option>
            ))}
        </Select>
      </ListItem>
    </>
  );
}
