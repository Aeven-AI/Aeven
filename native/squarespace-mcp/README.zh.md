# squarespace-mcp

[English](README.md) | 中文

Aeven 的 Squarespace 连接器服务。连接器为每个已连接的网站启动一个 stdio MCP 进程，因此模型可通过 Squarespace 的商务 API 读取并修改该网站的商店，而无需在任何工具调用中指定网站。

## 每个网站一个进程

连接器通过环境变量传入一个短期访问令牌，Squarespace 由令牌得知网站。令牌来自 Aeven API，由其持有网站的授权并负责刷新；令牌刷新后，进程会以新令牌重启。请求只发往 `api.squarespace.com`，且不跟随重定向。stdout 只承载 MCP 流。

## 环境变量

| 变量 | 含义 |
|---|---|
| `SQUARESPACE_ACCESS_TOKEN` | 该网站的访问令牌 |
| `SQUARESPACE_MAX_RESULT_BYTES` | 单次调用返回的最大结果文本，至少 1024；更长的结果会在字符边界处截断并加以说明 |
| `SQUARESPACE_REQUEST_TIMEOUT_MS` | 单次 API 调用的网络时限 |
| `SQUARESPACE_MAX_UPLOAD_BYTES` | 单次上传发送的最大图片文件 |
| `SQUARESPACE_READ_ROOTS` | 上传的图片必须位于其中的文件夹，分隔方式与 `PATH` 相同；为空时允许本进程可读的任何文件 |

## 工具

| 领域 | `readOnlyHint: true` | `readOnlyHint: false` |
|---|---|---|
| 网站 | `get_site`、`list_store_pages`、`list_shipping_options` | |
| 商品 | `browse_products`、`read_products` | `create_product`、`update_product`、`delete_product`、`create_variant`、`update_variant`、`delete_variant`、`upload_product_image`、`update_product_image`、`delete_product_image` |
| 库存 | `read_inventory` | `adjust_inventory` |
| 订单 | `browse_orders`、`read_order`、`browse_transactions` | `fulfill_order` |
| 联系人 | `search_customers`、`read_customer` | `create_customer`、`update_customer` |
| 折扣 | `browse_discounts` | `create_discount`、`update_discount`、`delete_discount` |

连接器无需批准即可运行标注为 `readOnlyHint: true` 的工具，其他工具一律先征求批准。

`browse_products` 和 `browse_orders` 返回每项的摘要，因为五十条完整记录会超出结果上限；`read_products` 和 `read_order` 返回全部内容。每个列表都把 `pagination` 放在最前，因此被截断的结果仍带有下一页的游标。只给出时间窗口一端的列表请求会补齐两端，这是 Squarespace 的要求；发送游标时不附带它已代表的筛选条件。

`update_discount` 先读取折扣，再连同改动整体发回，因为 Squarespace 的更新会替换所有字段。`adjust_inventory` 每次调用都发送新的 `Idempotency-Key`。令牌被拒、网站过期、缺少权限和速率限制都会作为失败调用返回，除 Squarespace 自己的消息外还说明下一步该做什么。

## 构建与测试

`pnpm --dir native/squarespace-mcp run build` 将 `aeven/` 编译为连接器启动的 `dist/main.js`；根目录的 `build:connectors` 步骤会运行它。`tests/` 下的测试随仓库单元测试运行，通过内存 MCP 客户端针对模拟的 API 驱动这些工具。

## 已知限制与延后工作

- Squarespace 的 API 只涵盖商务和联系人；无法读取或修改页面、博客文章和设计。
- 订单可以读取和履行，但不能创建、取消或退款。Squarespace 的订单创建接口用于导入其他销售渠道的订单，另外两项没有 API。
- 这里不能删除联系人，也不能修改其保存的地址，尽管 API 允许这两项操作。
- 与 API 一致，数字商品可以更新但不能创建。
