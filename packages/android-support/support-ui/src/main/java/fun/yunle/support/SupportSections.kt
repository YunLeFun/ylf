package `fun`.yunle.support

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/** Recommendations share Apple's catalog and offline artwork. The host decides how to open each website. */
@Composable
fun SupportAppsSection(
    currentProductId: String?,
    onOpenWebsite: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val repository = rememberRepository()
    val products by remember(repository) { repository.recommendations() }.collectAsState(emptyList())
    val visible = remember(products, currentProductId) { SupportCatalog.visible(products, currentProductId) }
    if (visible.isEmpty()) return
    SupportGroup("云乐坊作品", modifier) {
        visible.forEachIndexed { index, product ->
            key(product.id) {
                if (index > 0) Divider()
                SupportRow(
                    tag = "support.apps.${product.id}",
                    title = product.name,
                    subtitle = product.subtitle,
                    onClick = { onOpenWebsite(product.website) },
                ) {
                    key(product.icon) {
                        val artwork by remember(repository, product.id, product.icon) {
                            repository.artwork(product)
                        }.collectAsState(null)
                        val image = artwork
                        if (image == null) {
                            Badge(R.drawable.ylf_support_globe, MaterialTheme.colorScheme.primary)
                        } else {
                            val shape = RoundedCornerShape(7.dp)
                            Image(
                                bitmap = image.asImageBitmap(),
                                contentDescription = null,
                                modifier = Modifier.size(32.dp)
                                    .clip(shape)
                                    .border(0.5.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f), shape),
                            )
                        }
                    }
                }
            }
        }
    }
}

/** Action destinations and brand marks come only from packaged resources. */
@Composable
fun SupportSocialSection(
    onOpenWebsite: (String) -> Unit,
    onCopyOfficialAccount: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val repository = rememberRepository()
    val links by remember(repository) { repository.social() }.collectAsState(emptyList())
    if (links.isEmpty()) return
    SupportGroup("社交媒体", modifier) {
        links.forEachIndexed { index, link ->
            if (index > 0) Divider()
            val copy = link.id == "wechat"
            SupportRow(
                tag = if (copy) "support.wechat-official.copy" else "support.social.${link.id}",
                title = link.title,
                value = link.value,
                copy = copy,
                onClick = {
                    if (copy) link.value?.let(onCopyOfficialAccount) else link.url?.let(onOpenWebsite)
                },
            ) {
                when (link.id) {
                    "wechat" -> Badge(R.drawable.ylf_support_wechat, Color(0xFF07C160))
                    "github" -> Badge(R.drawable.ylf_support_github)
                    "x" -> Badge(R.drawable.ylf_support_x)
                    "bilibili" -> Badge(R.drawable.ylf_support_bilibili, Color(0xFFFB7299))
                    else -> Badge(R.drawable.ylf_support_globe, MaterialTheme.colorScheme.primary)
                }
            }
        }
    }
}

@Composable
private fun rememberRepository(): SupportRepository {
    val context = LocalContext.current.applicationContext
    return remember(context) { SupportRepository(context) }
}

@Composable
private fun SupportGroup(title: String, modifier: Modifier, content: @Composable () -> Unit) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.semantics { heading() },
        )
        Surface(
            shape = RoundedCornerShape(14.dp),
            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column { content() }
        }
    }
}

@Composable
private fun Divider() = HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

@Composable
private fun Badge(drawable: Int, color: Color = MaterialTheme.colorScheme.onSurface) {
    Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
        Icon(painterResource(drawable), contentDescription = null, tint = color, modifier = Modifier.size(21.dp))
    }
}

@Composable
private fun SupportRow(
    tag: String,
    title: String,
    subtitle: String? = null,
    value: String? = null,
    copy: Boolean = false,
    onClick: () -> Unit,
    leading: @Composable () -> Unit,
) {
    val stacked = LocalDensity.current.fontScale > 1.15f
    Row(
        modifier = Modifier.fillMaxWidth()
            .testTag(tag)
            .clickable(role = Role.Button, onClickLabel = if (copy) "复制公众号名称" else "打开网站", onClick = onClick)
            .heightIn(min = 48.dp)
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        leading()
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            val detail = subtitle ?: value?.takeIf { stacked }
            if (!detail.isNullOrBlank()) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (value != null && !stacked) {
            Text(value, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Icon(
            painterResource(if (copy) R.drawable.ylf_support_copy else R.drawable.ylf_support_open_in_new),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
        )
    }
}
