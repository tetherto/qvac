# 🔌 API Changes v0.24.0

## Run the SDK tools as qvac sdk <command> from @qvac/cli

PR: [#6319](https://github.com/tetherto/qvac/pull/6319)

```typescript
import { runSdkTools } from '@qvac/sdk-tools/cli'
runSdkTools({ name: 'qvac sdk', args: ['serve', '--openai'] })
```

```bash
qvac sdk serve --openai
qvac sdk bundle
```

---
