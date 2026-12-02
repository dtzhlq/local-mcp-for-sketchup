# 暂存 PBR 贴图包

开发分支的 `apply_native_appearance` 接受主机已暂存的贴图包。主机用 `ALMA_SKETCHUP_APPEARANCE_PBR_PACKAGE_ROOT` 指定绝对目录，在其下一层放置每个包。包 ID 只使用字母、数字、下划线和连字符。客户端传 ID，无需传文件路径。

一个包包含同尺寸的 RGB 8 位 `basecolor.png`、`roughness.png`、`normal.png`，法线使用 OpenGL 切线空间。另放置 `package.json`，记录素材来源和代表色。

```json
{
  "version": 1,
  "source": "本地生成的浅灰门墩石样件",
  "color": "#9c9996"
}
```

通过 `start_agent_task` 提交 `intent: "apply_native_appearance"`、稳定的幂等键及以下 `inputs`。

```json
{
  "runtime": "queue",
  "appearance": {
    "kind": "native_pbr",
    "target": "pid:126797",
    "pbr_package": "station-granite",
    "texture_size_mm": [460, 460],
    "rotation": 0
  }
}
```

目标必须是当前模型中唯一可编辑的根组或组件，且所涉定义的实例都是独享的。共享定义需要先按现有流程独立隔离。此入口为目标创建专用材质，并在叶组件的局部坐标中按毫米尺幅和旋转生成平面 UV。实例的缩放会影响模型空间中的图案大小。原地修改已共享材质是另一种操作。预览冻结目标、模型版本和贴图摘要，继续沿用本地批准、新连接、原生读回和另存副本流程。目标范围以内以可读的面和边核验，范围以外检查原生子树摘要。

先在副本中设定验收显示和环境，再运行贴图包任务，可用同镜头观察材质、阴影和反射。贴图包入口沿用当前显示设置。

暂存包保存前按目标逐面核验 UV，比较原有材质、保护范围、原生显示与光照。另存在当前镜头的副本后，可在副本上取原生近景，避免切换镜头时模型内始终朝向相机的组件跟随转动。HDRI 选材与场景对照可按需查阅[意向照片与 HDRI 匹配示例](examples/photo-pbr-hdri.md)。
