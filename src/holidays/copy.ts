import { getLocale, tr } from "../i18n";
import { holidayDates, type Holiday } from "./calendar";

interface HolidayCopy {
  date: string;
  action: string;
  replay: string;
  before: [string, string];
  after: [string, string];
}

export function holidayQuip(holiday: Holiday): string {
  switch (holiday) {
    case "snow": return tr("圣诞树我没碰。真的。");
    case "year": return tr("新年啦，回车换一行！");
    case "home": return tr("红包呢？我也拜年了。");
  }
}

export function holidayCopy(holiday: Holiday, today: string, spaces?: number): HolidayCopy {
  const firstDay = today === holidayDates[holiday][0];
  switch (holiday) {
    case "snow": {
      const extraDay = today === holidayDates.snow[1];
      const date = firstDay ? tr("平安夜") : extraDay ? tr("圣诞余温") : tr("圣诞节");
      return {
        date,
        action: tr("按下 Space，点亮圣诞树"),
        replay: tr("重播{0}彩蛋", date),
        before: spaces && spaces > 0
          ? [tr("今天敲了 {0} 次空格。", spaces.toLocaleString(getLocale())), tr("最后一下，好像掉出来一颗星星。")]
          : [tr("空格键上藏着一颗星星。"), tr("帮我把它送到树顶吧。")],
        after: [tr("这一格，留给你发呆。"), extraDay ? tr("树上的灯，我多留了一晚。") : tr("圣诞快乐呀，我陪你看一会儿雪。")],
      };
    }
    case "year": {
      const date = firstDay ? tr("元旦") : tr("新年");
      return {
        date,
        action: tr("按下 Enter，跨入 2027 年"),
        replay: tr("重播{0}彩蛋", date),
        before: [tr("2026 写到这儿，刚好一整页。"), tr("要一起换行吗？")],
        after: [tr("2027，新年快乐！"), tr("零点的烟花，我帮你存到现在啦。")],
      };
    }
    case "home": {
      const date = firstDay ? tr("除夕夜") : tr("春节");
      return {
        date,
        action: tr("按下 Home，点亮回家的灯"),
        replay: tr("重播{0}彩蛋", date),
        before: [tr("平时按它，光标就回到行首。"), tr("今天按它，咱们回家。")],
        after: [tr("饺子好了，趁热！"), tr("今晚的活跃高峰，应该在饭桌上。")],
      };
    }
  }
}
