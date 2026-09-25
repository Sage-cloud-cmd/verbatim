import { RouterProvider } from "react-router";

import { router } from "./app/router";
import { mount } from "./mount";

mount(<RouterProvider router={router} />);
