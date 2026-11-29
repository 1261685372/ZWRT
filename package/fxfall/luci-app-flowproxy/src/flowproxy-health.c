#define _POSIX_C_SOURCE 200809L
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

/* Probe the LAN SOCKS5 listener without requiring unauthenticated access or a live remote node. */
static long long now_ms(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static int wait_fd(int fd, short events, long long deadline)
{
	for (;;) {
		long long left = deadline - now_ms();
		if (left <= 0)
			return -1;
		struct pollfd p = { fd, events, 0 };
		int rc = poll(&p, 1, (int)left);
		if (rc < 0 && errno == EINTR)
			continue;
		if (rc <= 0)
			return -1;
		if (p.revents & (events | POLLERR | POLLHUP | POLLNVAL))
			return (p.revents & events) ? 0 : -1;
	}
}

int main(int argc, char **argv)
{
	if (argc != 4)
		return 2;

	char *end = NULL;
	long port = strtol(argv[2], &end, 10);
	if (!argv[2][0] || *end || port < 1 || port > 65535)
		return 2;

	long timeout = strtol(argv[3], &end, 10);
	if (!argv[3][0] || *end || timeout < 1 || timeout > 30)
		return 2;

	struct sockaddr_in a = {
		.sin_family = AF_INET,
		.sin_port = htons((uint16_t)port)
	};
	if (inet_pton(AF_INET, argv[1], &a.sin_addr) != 1)
		return 2;

#ifdef SOCK_CLOEXEC
	int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
#else
	int fd = socket(AF_INET, SOCK_STREAM, 0);
	if (fd >= 0)
		(void)fcntl(fd, F_SETFD, FD_CLOEXEC);
#endif
	if (fd < 0)
		return 1;

	int flags = fcntl(fd, F_GETFL, 0);
	if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) {
		close(fd);
		return 1;
	}

	long long deadline = now_ms() + timeout * 1000;
	int rc = connect(fd, (struct sockaddr *)&a, sizeof(a));
	if (rc < 0) {
		int error = 0;
		socklen_t size = sizeof(error);
		if (errno != EINPROGRESS || wait_fd(fd, POLLOUT, deadline) != 0 ||
		    getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) != 0 || error != 0) {
			close(fd);
			return 1;
		}
	}

	/* Offer No-Auth (0x00) and Username/Password (0x02) so authenticated SOCKS5 servers pass. */
	const unsigned char greeting[] = { 5, 2, 0, 2 };
	size_t sent = 0, received = 0;
	unsigned char answer[2];

	while (sent < sizeof(greeting)) {
		if (wait_fd(fd, POLLOUT, deadline) != 0) {
			close(fd);
			return 1;
		}
		ssize_t n = send(fd, greeting + sent, sizeof(greeting) - sent, MSG_NOSIGNAL);
		if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
			continue;
		if (n <= 0) {
			close(fd);
			return 1;
		}
		sent += (size_t)n;
	}

	while (received < sizeof(answer)) {
		if (wait_fd(fd, POLLIN, deadline) != 0) {
			close(fd);
			return 1;
		}
		ssize_t n = recv(fd, answer + received, sizeof(answer) - received, 0);
		if (n < 0 && (errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK))
			continue;
		if (n <= 0) {
			close(fd);
			return 1;
		}
		received += (size_t)n;
	}

	close(fd);
	return (answer[0] == 5 && answer[1] != 0xff) ? 0 : 1;
}
