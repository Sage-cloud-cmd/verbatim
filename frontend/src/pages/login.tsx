import { mount } from "../mount";
import { ShellNotice } from "../shell/ShellNotice";

mount(
  <ShellNotice
    title="登录"
    detail="登录还没有搬到新版页面。请到现在的登录页完成登录，登录后新版工作台在 /next。"
    actionHref="/login"
    actionLabel="去登录"
  />,
);
