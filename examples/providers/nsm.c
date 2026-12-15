/*
 * One Linux NSM call per process. This program accepts only the three
 * fixed-size public fields prepared by the measured TLS endpoint.
 * The only supported AWS NSM command is Attestation.
 */
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/nsm.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <unistd.h>

static int append(unsigned char *dst, size_t *at, const void *data, size_t len) {
    if (len > NSM_REQUEST_MAX_SIZE - *at) return 0;
    memcpy(dst + *at, data, len);
    *at += len;
    return 1;
}

int main(int argc, char **argv) {
    int describe = argc == 2 && strcmp(argv[1], "--request") == 0;
    if (argc != 1 && !describe) return 2;
    unsigned char input[32+32+65], request[NSM_REQUEST_MAX_SIZE], response[NSM_RESPONSE_MAX_SIZE];
    size_t used = 0;
    if (fread(input, 1, sizeof input, stdin) != sizeof input ||
        fgetc(stdin) != EOF || ferror(stdin) || input[64] != 4) return 2;
    /* Definite-length CBOR, matching aws-nitro-enclaves-nsm-api Request.
     * The length bytes for the fields are 32, 32 and 65, respectively. */
    static const char first[] = "\xa1\x6b" "Attestation" "\xa3\x69" "user_data" "\x58\x20";
    static const char second[] = "\x65" "nonce" "\x58\x20";
    static const char third[] = "\x6a" "public_key" "\x58\x41";
    if (!append(request, &used, first, sizeof first-1) ||
        !append(request, &used, input+32, 32) ||
        !append(request, &used, second, sizeof second-1) ||
        !append(request, &used, input, 32) ||
        !append(request, &used, third, sizeof third-1) ||
        !append(request, &used, input+64, 65)) return 2;
    /* Encoding inspection only. There is no argument to supply evidence. */
    if (describe) return fwrite(request, 1, used, stdout) != used || fflush(stdout);
    int fd = open("/dev/nsm", O_RDWR | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) { perror("Open Nitro Secure Module"); return 3; }
    struct stat info;
    if (fstat(fd, &info) != 0 || !S_ISCHR(info.st_mode)) { close(fd); return 3; }
    struct nsm_raw raw = {
        .request = { .addr = (uintptr_t)request, .len = used },
        .response = { .addr = (uintptr_t)response, .len = sizeof response }
    };
    if (ioctl(fd, NSM_IOCTL_RAW, &raw) != 0) {
        perror("Nitro attestation"); close(fd); return 4;
    }
    close(fd);
    size_t n = raw.response.len;
    if (!n || n > sizeof response) return 4;
    return fwrite(response, 1, n, stdout) != n || fflush(stdout);
}
