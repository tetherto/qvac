#import <UIKit/UIKit.h>
#import <CommonCrypto/CommonDigest.h>
#include <atomic>
#include <vector>
#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>
#include <os/proc.h>

static NSString *const url = @"https://huggingface.co/loom-fun/Qwen4-35B-A3B-GGUF/resolve/900d704785a9c33062361bf7d773655f99d30fe6/Qwen4-35B-A3B-Q4_K_M.gguf";
static const long long length = 36007915136LL;
static const long long part = 64LL << 20;
static UILabel *label;
static NSString *model;

static void show(NSString *message) {
    dispatch_async(dispatch_get_main_queue(), ^{
        label.text = message;
        label.accessibilityLabel = message;
    });
}

static bool fetch(NSURLSession *session, int fd, long long offset, long long size, int attempt) {
    auto target = [NSURL URLWithString:[NSString stringWithFormat:@"%@?download=true&part=%lld&attempt=%d",url,offset,attempt]];
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:target];
    [request setValue:[NSString stringWithFormat:@"bytes=%lld-%lld", offset, offset+size-1] forHTTPHeaderField:@"Range"];
    [request setValue:@"identity" forHTTPHeaderField:@"Accept-Encoding"];
    auto done = dispatch_semaphore_create(0);
    __block bool ok = false;
    NSURLSessionDownloadTask *task = [session downloadTaskWithRequest:request completionHandler:^(NSURL *file, NSURLResponse *response, NSError *error) {
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
        NSString *expected = [NSString stringWithFormat:@"bytes %lld-%lld/%lld",offset,offset+size-1,length];
        if (http.statusCode == 206 && [[http valueForHTTPHeaderField:@"Content-Range"] isEqual:expected]) {
            NSData *block = [NSData dataWithContentsOfURL:file options:NSDataReadingMappedIfSafe error:nil];
            ok = block.length == size && pwrite(fd, block.bytes, size, offset) == size;
        }
        if (!ok) show([NSString stringWithFormat:@"retry http=%ld error=%ld",(long)http.statusCode,(long)error.code]);
        dispatch_semaphore_signal(done);
    }];
    [task resume];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    return ok;
}

static bool verify(int fd) {
    if (lseek(fd,0,SEEK_SET) != 0) return false;
    CC_SHA256_CTX state;
    CC_SHA256_Init(&state);
    std::vector<uint8_t> buf(8<<20);
    ssize_t n;
    while ((n = read(fd,buf.data(),buf.size())) > 0) CC_SHA256_Update(&state, buf.data(), n);
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256_Final(hash, &state);
    NSMutableString *digest = [NSMutableString string];
    for (auto b : hash) [digest appendFormat:@"%02x",b];
    return n == 0 && [digest isEqual:@"064e8f1ca0dd253ca8e6ee0120824aec43c005163654e69f7f770bf640197dea"];
}

static NSString *stage() {
    auto fm = NSFileManager.defaultManager;
    if ([fm fileExistsAtPath:model]) return @"READY";
    long long freeBytes = [[fm attributesOfFileSystemForPath:NSHomeDirectory() error:nil][NSFileSystemFreeSize] longLongValue];
    if (freeBytes < 62000000000LL) return [NSString stringWithFormat:@"FAIL storage %lld",freeBytes];
    NSString *tmp = [model stringByAppendingString:@".partial"];
    int fd = open(tmp.fileSystemRepresentation, O_RDWR|O_CREAT|O_TRUNC, 0600);
    if (fd < 0) return @"FAIL open";
    auto config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    config.timeoutIntervalForResource = 180;
    config.URLCache = nil;
    auto session = [NSURLSession sessionWithConfiguration:config];
    std::atomic<long long> downloaded(0), pending(0); auto bytes = &downloaded; auto next = &pending;
    std::atomic<bool> failure(false); auto failed = &failure;
    dispatch_apply(4, dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^(size_t) {
        while (!*failed) @autoreleasepool {
            long long offset = next->fetch_add(part);
            if (offset >= length) break;
            long long size = MIN(length-offset, part);
            bool ok = false;
            for (int retry = 0; retry < 5 && !ok; ++retry) {
                if (retry) [NSThread sleepForTimeInterval:retry*2];
                ok = fetch(session,fd,offset,size,retry);
            }
            if (!ok) { *failed = true; break; }
            show([NSString stringWithFormat:@"download %lld MB", (bytes->fetch_add(size)+size)/1000000]);
        }
    });
    [session finishTasksAndInvalidate];
    show(@"verifying");
    bool good = !*failed && *bytes == length && verify(fd);
    close(fd);
    if (!good) return *failed ? @"FAIL download" : @"FAIL checksum";
    return [fm moveItemAtPath:tmp toPath:model error:nil] ? @"READY" : @"FAIL rename";
}

@interface Phone : UIResponder <UIApplicationDelegate, UIWindowSceneDelegate>
@property(nonatomic,strong) UIWindow *window;
@end
@implementation Phone
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    auto root = [UIViewController new];
    root.view.backgroundColor = UIColor.whiteColor;
    label = [[UILabel alloc] initWithFrame:CGRectMake(12, 80, 340, 280)];
    label.numberOfLines = 0;
    label.textColor = UIColor.blackColor;
    label.text = @"starting";
    [root.view addSubview:label];
    for (int i = 0; i < 2; ++i) {
        auto button = [UIButton buttonWithType:UIButtonTypeSystem];
        button.frame = CGRectMake(30,380+70*i,280,60);
        [button setTitle:i ? @"Upstream" : @"Fabric" forState:UIControlStateNormal];
        [button addTarget:self action:@selector(run:) forControlEvents:UIControlEventTouchUpInside];
        [root.view addSubview:button];
    }
    self.window.rootViewController = root;
    [self.window makeKeyAndVisible];
    UIApplication.sharedApplication.idleTimerDisabled = YES;
    model = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/qwen.gguf"];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        @autoreleasepool { show(stage()); }
    });
}
- (void)run:(UIButton *)button {
    if (![label.text isEqual:@"READY"]) return;
    NSString *name = button.currentTitle;
    label.text = @"launch";
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        @autoreleasepool {
            NSString *lib = [NSString stringWithFormat:@"%@/%@.framework/%@", NSBundle.mainBundle.privateFrameworksPath,name,name];
            void *handle = dlopen(lib.fileSystemRepresentation, RTLD_NOW|RTLD_LOCAL);
            using Measure = NSString *(*)(NSString *,void (^)(NSString *));
            auto measure = handle ? (Measure)dlsym(handle,"measure") : nullptr;
            if (!measure) { show(@"FAIL framework"); return; }
            show([NSString stringWithFormat:@"load %zu MiB available",os_proc_available_memory()>>20]);
            show(measure(model, ^(NSString *s){show(s);}));
        }
    });
}
@end

int main(int argc,char **argv) {
    @autoreleasepool { return UIApplicationMain(argc,argv,nil,@"Phone"); }
}
