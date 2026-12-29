import { autoGrowTextArea } from "../app/utils";

describe("autoGrowTextArea 长文本保护", () => {
  test("超长文本只取末尾有限字符测量，不把整段塞进隐藏 div", () => {
    const textarea = document.createElement("textarea");
    textarea.value = "x".repeat(30000);
    document.body.appendChild(textarea);

    autoGrowTextArea(textarea);

    const measure = document.getElementById("__measure");
    expect(measure).toBeTruthy();
    expect((measure as HTMLElement).innerText.length).toBeLessThanOrEqual(1000);

    textarea.remove();
  });

  test("长文本中间改动、末尾不变时跳过 innerText 重排", () => {
    const textarea = document.createElement("textarea");
    const tail = "t".repeat(1200);
    textarea.value = "a".repeat(20000) + tail;
    document.body.appendChild(textarea);

    autoGrowTextArea(textarea);
    const measure = document.getElementById("__measure") as HTMLElement;
    expect(measure.innerText).toBe(tail.slice(-1000));

    let writes = 0;
    const desc = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "innerText",
    );
    Object.defineProperty(measure, "innerText", {
      configurable: true,
      get: () => (desc?.get ? desc.get.call(measure) : ""),
      set: (v: string) => {
        writes += 1;
        if (desc?.set) desc.set.call(measure, v);
      },
    });

    // 在长文本中间插入一个字符：末尾 1000 字符不变
    textarea.value = "a".repeat(10000) + "X" + "a".repeat(10000) + tail;
    autoGrowTextArea(textarea);
    expect(writes).toBe(0);

    textarea.remove();
  });
});
