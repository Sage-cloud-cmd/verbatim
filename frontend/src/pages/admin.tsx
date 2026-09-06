import { mount } from "../mount";
import { ShellNotice } from "../shell/ShellNotice";

mount(
  <ShellNotice
    title="站长后台"
    detail="站长后台还没有搬到新版页面。账号审批、容量水位与运行状态都在现在的控制台里，功能完整可用。"
    actionHref="/admin"
    actionLabel="打开站长后台"
  />,
);
