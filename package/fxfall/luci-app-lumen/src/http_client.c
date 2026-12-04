/* SPDX-License-Identifier: MIT */
/*
 * http_client.c - In-process libcurl HTTPS client & RFC 3986 URL encoder
 */
#include "lumend.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <unistd.h>
#include <curl/curl.h>

typedef struct {
	char *data;
	size_t len;
	size_t cap;
} mem_buf_t;

static size_t write_mem_cb(void *contents, size_t size, size_t nmemb, void *userp)
{
	size_t realsize = size * nmemb;
	mem_buf_t *mem = (mem_buf_t *)userp;
	if (mem->len + realsize + 1 > 2 * 1024 * 1024)
		return 0;
	if (mem->len + realsize + 1 > mem->cap) {
		size_t ncap = mem->cap ? mem->cap * 2 : 4096;
		while (ncap < mem->len + realsize + 1)
			ncap *= 2;
		char *nd = realloc(mem->data, ncap);
		if (!nd) return 0;
		mem->data = nd;
		mem->cap = ncap;
	}
	memcpy(mem->data + mem->len, contents, realsize);
	mem->len += realsize;
	mem->data[mem->len] = '\0';
	return realsize;
}

static void trim_crlf(char *s)
{
	size_t n = strlen(s);
	while (n > 0 && (s[n - 1] == '\r' || s[n - 1] == '\n' || s[n - 1] == ' ' || s[n - 1] == '\t'))
		s[--n] = '\0';
}

static size_t header_cb(char *buffer, size_t size, size_t nitems, void *userdata)
{
	size_t total = size * nitems;
	lumen_http_resp_t *rh = (lumen_http_resp_t *)userdata;
	char line[768];
	size_t clen = total < sizeof(line) - 1 ? total : sizeof(line) - 1;
	memcpy(line, buffer, clen);
	line[clen] = '\0';

	if (strncasecmp(line, "Location:", 9) == 0) {
		char *v = line + 9;
		while (*v == ' ' || *v == '\t') v++;
		snprintf(rh->location, sizeof(rh->location), "%.*s", (int)(sizeof(rh->location) - 1), v);
		trim_crlf(rh->location);
	} else if (strncasecmp(line, "Replay-Nonce:", 13) == 0) {
		char *v = line + 13;
		while (*v == ' ' || *v == '\t') v++;
		snprintf(rh->replay_nonce, sizeof(rh->replay_nonce), "%.*s", (int)(sizeof(rh->replay_nonce) - 1), v);
		trim_crlf(rh->replay_nonce);
	}
	return total;
}

void lumen_url_encode(const char *in, char *out, size_t out_sz)
{
	if (!out || out_sz == 0)
		return;
	size_t w = 0;
	for (const unsigned char *p = (const unsigned char *)(in ? in : ""); *p && w + 4 < out_sz; p++) {
		unsigned char c = *p;
		if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
		    c == '-' || c == '_' || c == '.' || c == '~') {
			out[w++] = (char)c;
		} else {
			w += (size_t)snprintf(out + w, out_sz - w, "%%%02X", c);
		}
	}
	out[w] = '\0';
}

int lumen_http_perform(const lumen_http_req_t *req, lumen_http_resp_t *resp)
{
	memset(resp, 0, sizeof(*resp));
	if (!req || !req->url) {
		snprintf(resp->err, sizeof(resp->err), "missing url");
		return -1;
	}

	CURL *curl = curl_easy_init();
	if (!curl) {
		snprintf(resp->err, sizeof(resp->err), "curl_easy_init failed");
		return -1;
	}

	struct curl_slist *hdr_list = NULL;
	for (int i = 0; i < req->header_count && req->headers; i++) {
		if (req->headers[i])
			hdr_list = curl_slist_append(hdr_list, req->headers[i]);
	}

	mem_buf_t mbuf = { .data = calloc(1, 1), .len = 0, .cap = 1 };
	const char *method = req->method ? req->method : "GET";
	long timeout_s = req->timeout_sec > 0 ? req->timeout_sec : 20;

	curl_easy_setopt(curl, CURLOPT_URL, req->url);
	curl_easy_setopt(curl, CURLOPT_USERAGENT, "Lumen/" LUMEN_VERSION);
	curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 10L);
	curl_easy_setopt(curl, CURLOPT_TIMEOUT, timeout_s);
	curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 0L);
	curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_mem_cb);
	curl_easy_setopt(curl, CURLOPT_WRITEDATA, &mbuf);
	curl_easy_setopt(curl, CURLOPT_HEADERFUNCTION, header_cb);
	curl_easy_setopt(curl, CURLOPT_HEADERDATA, resp);

	if (req->ip_family == 4)
		curl_easy_setopt(curl, CURLOPT_IPRESOLVE, CURL_IPRESOLVE_V4);
	else if (req->ip_family == 6)
		curl_easy_setopt(curl, CURLOPT_IPRESOLVE, CURL_IPRESOLVE_V6);

	if (access("/etc/ssl/certs/ca-certificates.crt", R_OK) == 0)
		curl_easy_setopt(curl, CURLOPT_CAINFO, "/etc/ssl/certs/ca-certificates.crt");

	if (req->direct_noproxy)
		curl_easy_setopt(curl, CURLOPT_NOPROXY, "*");
	if (req->userpwd && req->userpwd[0])
		curl_easy_setopt(curl, CURLOPT_USERPWD, req->userpwd);
	if (hdr_list)
		curl_easy_setopt(curl, CURLOPT_HTTPHEADER, hdr_list);

	if (strcmp(method, "HEAD") == 0) {
		curl_easy_setopt(curl, CURLOPT_NOBODY, 1L);
	} else {
		curl_easy_setopt(curl, CURLOPT_CUSTOMREQUEST, method);
		if (req->body != NULL) {
			curl_easy_setopt(curl, CURLOPT_POSTFIELDS, req->body);
			curl_easy_setopt(curl, CURLOPT_POSTFIELDSIZE, (long)strlen(req->body));
		}
	}

	CURLcode cres = curl_easy_perform(curl);
	if (cres == CURLE_OK) {
		curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &resp->status);
		resp->ok = (resp->status >= 200 && resp->status < 300);
	} else {
		snprintf(resp->err, sizeof(resp->err), "%s", curl_easy_strerror(cres));
	}

	resp->body = mbuf.data;
	resp->body_len = mbuf.len;
	if (resp->body && resp->body[0] != '\0')
		resp->json = json_tokener_parse(resp->body);

	curl_slist_free_all(hdr_list);
	curl_easy_cleanup(curl);
	return (cres == CURLE_OK) ? 0 : -1;
}

void lumen_http_resp_free(lumen_http_resp_t *resp)
{
	if (!resp)
		return;
	if (resp->json) {
		json_object_put(resp->json);
		resp->json = NULL;
	}
	free(resp->body);
	resp->body = NULL;
	resp->body_len = 0;
}
